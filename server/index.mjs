// Habits licence server — runs on your laptop (Node 18+, no npm packages needed).
//
//   node server/index.mjs        (or double-click server/start.bat on Windows)
//
// PUBLIC (through your tunnel):   POST /api/activate   POST /api/check   GET /api/ping
// ADMIN  (only on this laptop):   http://localhost:8787/   → create / revoke / restore passes
//
// Settings (optional, environment variables):
//   PORT=8787  GRACE_DAYS=7  BIND_DEVICE=1 (0 = one pass may be used on many phones)

import { randomBytes, randomInt, sign, verify } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DATA_DIR, loadOrCreateKeys } from "./keys.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const GRACE_DAYS = Number(process.env.GRACE_DAYS || 7);
const BIND_DEVICE = process.env.BIND_DEVICE !== "0";
const PASSES_FILE = join(DATA_DIR, "passes.json");

const PLAN_DAYS = { trial: 1, hunter: 30, monarch: null };
const PREFIX = { trial: "T", hunter: "H", monarch: "M" };
const ALPHA = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const DAY = 86_400_000;

const keys = loadOrCreateKeys();
if (keys.created) {
  console.log("✓ Created new signing keys. Now run:  node server/setup.mjs https://your-server-url");
}

// ── storage ─────────────────────────────────────────────────────────

let db = { passes: [] };
if (existsSync(PASSES_FILE)) db = JSON.parse(readFileSync(PASSES_FILE, "utf8"));

function save() {
  if (existsSync(PASSES_FILE)) copyFileSync(PASSES_FILE, join(DATA_DIR, "passes.bak.json"));
  const tmp = `${PASSES_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(db, null, 2));
  renameSync(tmp, PASSES_FILE);
}

const iso = (ms) => new Date(ms).toISOString();
const findPass = (id) => db.passes.find((p) => p.id === id);

function statusOf(p, now = Date.now()) {
  if (p.revoked) return "revoked";
  if (!p.activatedAt) return "unused";
  if (p.expiresAt && now >= Date.parse(p.expiresAt)) return "expired";
  return "active";
}

// ── ids / passwords / tokens ────────────────────────────────────────

function randomChars(n) {
  let out = "";
  for (let i = 0; i < n; i += 1) out += ALPHA[randomInt(ALPHA.length)];
  return out;
}

function newPass(plan, note) {
  let id;
  do {
    const body = randomChars(8);
    id = `${PREFIX[plan]}-${body.slice(0, 4)}-${body.slice(4)}`;
  } while (findPass(id));
  const pw = randomChars(10);
  return {
    id,
    password: `${pw.slice(0, 5)}-${pw.slice(5)}`,
    plan,
    note: note || "",
    createdAt: iso(Date.now()),
    activatedAt: null,
    expiresAt: null,
    deviceId: null,
    revoked: false,
    lastCheckAt: null,
  };
}

function canonicalId(raw) {
  const c = String(raw ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (c.length !== 9 || !"THM".includes(c[0])) return null;
  for (const ch of c.slice(1)) if (!ALPHA.includes(ch)) return null;
  return `${c[0]}-${c.slice(1, 5)}-${c.slice(5)}`;
}

function canonicalPassword(raw) {
  const c = String(raw ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (c.length !== 10) return null;
  for (const ch of c) if (!ALPHA.includes(ch)) return null;
  return `${c.slice(0, 5)}-${c.slice(5)}`;
}

const b64u = (buf) => Buffer.from(buf).toString("base64url");

function issueToken(p) {
  const now = Date.now();
  const payload = {
    v: 1,
    id: p.id,
    plan: p.plan,
    deviceId: p.deviceId,
    activatedAt: p.activatedAt,
    expiresAt: p.expiresAt,
    issuedAt: iso(now),
    validUntil: iso(now + GRACE_DAYS * DAY),
  };
  const body = Buffer.from(JSON.stringify(payload));
  return `${b64u(body)}.${b64u(sign(null, body, keys.privateKey))}`;
}

function readToken(token) {
  try {
    const [body, sig] = String(token).split(".");
    const bodyBuf = Buffer.from(body, "base64url");
    if (!verify(null, bodyBuf, keys.publicKeyObject, Buffer.from(sig, "base64url"))) return null;
    return JSON.parse(bodyBuf.toString("utf8"));
  } catch {
    return null;
  }
}

// ── http helpers ────────────────────────────────────────────────────

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, ngrok-skip-browser-warning",
  "Access-Control-Max-Age": "86400",
};

function send(res, status, data, extra = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": typeof data === "string" ? "text/html; charset=utf-8" : "application/json",
    "Cache-Control": "no-store",
    ...extra,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 16_384) req.destroy();
      else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

const FORWARD_HEADERS = ["x-forwarded-for", "x-forwarded-host", "forwarded", "cf-connecting-ip", "cf-ray", "x-real-ip", "cf-visitor", "cdn-loop"];

/** Admin = browser on THIS laptop only. Anything that came through a tunnel is refused. */
function isLocalAdmin(req) {
  const host = String(req.headers.host || "").replace(/:\d+$/, "").toLowerCase();
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) return false;
  if (FORWARD_HEADERS.some((h) => req.headers[h] !== undefined)) return false;
  const ra = req.socket.remoteAddress || "";
  return ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
}

const clientIp = (req) =>
  String(req.headers["cf-connecting-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0] || req.socket.remoteAddress || "?").trim();

const fails = new Map(); // ip → { n, reset }
function tooManyFails(ip) {
  const f = fails.get(ip);
  return Boolean(f && f.reset > Date.now() && f.n >= 15);
}
function noteFail(ip) {
  const f = fails.get(ip);
  if (!f || f.reset <= Date.now()) fails.set(ip, { n: 1, reset: Date.now() + 10 * 60_000 });
  else f.n += 1;
}

const log = (...a) => console.log(new Date().toLocaleString(), ...a);

// ── public API (used by the app) ────────────────────────────────────

async function activate(req, res) {
  const ip = clientIp(req);
  if (tooManyFails(ip)) return send(res, 429, { error: "Too many wrong tries. Wait 10 minutes." }, CORS);
  const body = await readBody(req);
  const id = canonicalId(body.id);
  const password = canonicalPassword(body.password);
  const deviceId = typeof body.deviceId === "string" ? body.deviceId.slice(0, 64) : "";
  const p = id ? findPass(id) : null;
  if (!p || !password || !deviceId || p.password !== password) {
    noteFail(ip);
    log("✗ wrong login", id ?? "?", ip);
    return send(res, 401, { error: "Wrong ID or password." }, CORS);
  }
  if (p.revoked) return send(res, 403, { reason: "revoked", error: "This ID-pass was revoked." }, CORS);
  if (statusOf(p) === "expired") return send(res, 403, { reason: "expired", error: "This ID-pass has expired." }, CORS);
  if (BIND_DEVICE && p.deviceId && p.deviceId !== deviceId) {
    log("✗ other phone tried", p.id);
    return send(res, 403, { reason: "device", error: "This ID-pass is already used on another phone. Ask the admin to reset it." }, CORS);
  }
  const now = Date.now();
  if (!p.activatedAt) {
    p.activatedAt = iso(now);
    const days = PLAN_DAYS[p.plan];
    p.expiresAt = days === null ? null : iso(now + days * DAY);
    log("✓ activated", p.id, p.plan);
  }
  p.deviceId = deviceId;
  p.lastCheckAt = iso(now);
  save();
  return send(res, 200, { token: issueToken(p) }, CORS);
}

async function check(req, res) {
  const body = await readBody(req);
  const payload = readToken(body.token);
  const p = payload ? findPass(payload.id) : null;
  if (!payload || !p) return send(res, 200, { status: "unknown" }, CORS);
  if (p.revoked) return send(res, 200, { status: "revoked" }, CORS);
  if (statusOf(p) === "expired") return send(res, 200, { status: "expired" }, CORS);
  const deviceId = typeof body.deviceId === "string" ? body.deviceId.slice(0, 64) : "";
  if (BIND_DEVICE && (p.deviceId !== deviceId || payload.deviceId !== deviceId)) return send(res, 200, { status: "device" }, CORS);
  p.lastCheckAt = iso(Date.now());
  save();
  return send(res, 200, { status: "active", token: issueToken(p) }, CORS);
}

// ── admin API (laptop only) ─────────────────────────────────────────

function adminView(p) {
  return { ...p, status: statusOf(p) };
}

async function admin(req, res, url) {
  if (req.headers["x-admin"] !== "1") return send(res, 403, { error: "Forbidden" });
  const m = /^\/admin\/api\/passes(?:\/([A-Z0-9-]+)(?:\/(revoke|restore|reset-device))?)?$/.exec(url.pathname);
  if (!m) return send(res, 404, { error: "Not found" });
  const [, id, action] = m;

  if (!id && req.method === "GET") {
    return send(res, 200, {
      passes: [...db.passes].reverse().map(adminView),
      graceDays: GRACE_DAYS,
      bindDevice: BIND_DEVICE,
    });
  }
  if (!id && req.method === "POST") {
    const body = await readBody(req);
    const plan = ["trial", "hunter", "monarch"].includes(body.plan) ? body.plan : "hunter";
    const count = Math.min(Math.max(Number(body.count) || 1, 1), 50);
    const made = [];
    for (let i = 0; i < count; i += 1) {
      const p = newPass(plan, String(body.note ?? "").slice(0, 80));
      db.passes.push(p);
      made.push(adminView(p));
    }
    save();
    log("+ created", made.map((p) => p.id).join(", "));
    return send(res, 200, { created: made });
  }
  const p = id ? findPass(id) : null;
  if (!p) return send(res, 404, { error: "Unknown pass" });
  if (req.method === "POST" && action === "revoke") {
    p.revoked = true;
    log("⛔ revoked", p.id);
  } else if (req.method === "POST" && action === "restore") {
    p.revoked = false;
    log("↩ restored", p.id);
  } else if (req.method === "POST" && action === "reset-device") {
    p.deviceId = null;
    log("📱 device reset", p.id);
  } else if (req.method === "DELETE" && !action) {
    db.passes = db.passes.filter((x) => x !== p);
    log("🗑 deleted", p.id);
    save();
    return send(res, 200, { ok: true });
  } else {
    return send(res, 405, { error: "Method not allowed" });
  }
  save();
  return send(res, 200, { pass: adminView(p) });
}

// ── router ──────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://x");
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      return res.end();
    }
    if (url.pathname === "/api/ping") return send(res, 200, { ok: true, time: iso(Date.now()) }, CORS);
    if (url.pathname === "/api/activate" && req.method === "POST") return await activate(req, res);
    if (url.pathname === "/api/check" && req.method === "POST") return await check(req, res);

    if (url.pathname.startsWith("/admin/api/")) {
      if (!isLocalAdmin(req)) return send(res, 403, { error: "Admin works only on the laptop itself." });
      return await admin(req, res, url);
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/admin")) {
      if (isLocalAdmin(req)) return send(res, 200, readFileSync(join(here, "admin.html"), "utf8"));
      return send(res, 200, "<p style='font:16px system-ui;padding:2rem'>Habits licence server is running ✅</p>");
    }
    return send(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    return send(res, 500, { error: "Server error" });
  }
});

// 127.0.0.1 only → nothing on your Wi-Fi can reach it; just the tunnel on this laptop.
server.listen(PORT, "127.0.0.1", () => {
  console.log("\n  Habits licence server is running ✅");
  console.log(`  Admin panel (this laptop only):  http://localhost:${PORT}/`);
  console.log(`  Offline grace for users:         ${GRACE_DAYS} days`);
  console.log(`  Data (passes + keys):            ${DATA_DIR}`);
  console.log(`  One phone per pass:              ${BIND_DEVICE ? "yes" : "no"}`);
  console.log(`  Public key (already in the app after setup):\n  ${keys.publicKey}\n`);
  console.log("  Now start your tunnel (see server/README.md). Keep this window open.\n");
});
