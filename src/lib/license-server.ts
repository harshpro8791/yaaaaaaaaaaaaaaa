"use client";

// APK ⇄ laptop licence server.
//
//  • First login needs the server (it checks ID + password and binds the pass to this phone).
//  • After that the app works OFFLINE for a grace period (default 7 days, set by the server).
//  • Whenever the phone is online the pass is re-checked, so a revoke reaches it.
//  • Past the grace period the app locks until it can reach the server again.

import { clearLicense, loadLicense, saveLicense, type StoredLicense } from "@/lib/license-client";
import { canonicalId } from "@/lib/license";
import { LICENSE_PUBLIC_KEY, LICENSE_SERVER_URL } from "@/lib/license-config";
import { PLANS } from "@/lib/plans";
import { verifyToken, type TokenPayload } from "@/lib/license-token";

export const SERVER_MODE =
  process.env.NEXT_PUBLIC_APP_MODE === "apk" && LICENSE_SERVER_URL.length > 0 && LICENSE_PUBLIC_KEY.length > 0;

const DEVICE_KEY = "habits-device-v1";
const CLOCK_KEY = "habits-clock-v1";
const MSG_KEY = "habits-login-msg-v1";
const RECHECK_MS = 12 * 3_600_000; // re-verify at launch if the last check is older than this
const BG_THROTTLE_MS = 10 * 60_000;

const base = () => LICENSE_SERVER_URL.replace(/\/+$/, "");

// ── small storage helpers ────────────────────────────────────────────

export function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      const bytes = new Uint8Array(16);
      if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
      else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
      id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "no-storage";
  }
}

/** True if the phone clock went backwards (someone trying to stretch the grace period). */
function touchClock(): boolean {
  const now = Date.now();
  let last = 0;
  try {
    last = Number(localStorage.getItem(CLOCK_KEY)) || 0;
    localStorage.setItem(CLOCK_KEY, String(Math.max(last, now)));
  } catch {
    /* ignore */
  }
  return last > 0 && now < last - 5 * 60_000;
}

function resetClock() {
  try {
    localStorage.setItem(CLOCK_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
}

export function setLoginMessage(message: string) {
  try {
    localStorage.setItem(MSG_KEY, message);
  } catch {
    /* ignore */
  }
}

export function takeLoginMessage(): string | undefined {
  try {
    const m = localStorage.getItem(MSG_KEY);
    if (m) localStorage.removeItem(MSG_KEY);
    return m ?? undefined;
  } catch {
    return undefined;
  }
}

// ── network ──────────────────────────────────────────────────────────

type Reply = { ok: boolean; status: number; data: Record<string, unknown> };

async function post(path: string, body: unknown, timeoutMs: number): Promise<Reply | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base()}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "ngrok-skip-browser-warning": "1" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: ctrl.signal,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    // A tunnel with nothing behind it (laptop off) answers 5xx with an HTML page.
    if (res.status >= 502 && res.status <= 504) return null;
    if (res.status === 404 && typeof data.error !== "string") return null;
    return { ok: res.ok, status: res.status, data };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function storedFrom(token: string, payload: TokenPayload, previous?: StoredLicense): StoredLicense {
  return {
    id: payload.id,
    password: previous?.password ?? "",
    plan: payload.plan,
    isAdmin: false,
    activatedAt: payload.activatedAt,
    expiresAt: payload.expiresAt,
    token,
    validUntil: payload.validUntil,
    checkedAt: Date.now(),
  };
}

// ── login ────────────────────────────────────────────────────────────

export async function activateOnServer(
  idRaw: string,
  password: string,
): Promise<{ ok: true; license: StoredLicense } | { ok: false; error: string }> {
  const id = canonicalId(idRaw);
  if (!id) return { ok: false, error: "ID looks wrong — it should look like H-7KX2-QM4P." };
  const reply = await post("/api/activate", { id, password, deviceId: getDeviceId() }, 15_000);
  if (!reply) return { ok: false, error: "Can't reach the server right now. Check your internet and try again in a bit." };
  if (!reply.ok) {
    return { ok: false, error: typeof reply.data.error === "string" ? reply.data.error : "Could not unlock. Try again." };
  }
  const token = typeof reply.data.token === "string" ? reply.data.token : "";
  const payload = verifyToken(token, LICENSE_PUBLIC_KEY);
  if (!payload || payload.deviceId !== getDeviceId()) {
    return { ok: false, error: "The server's answer could not be verified. Is the app built with the right key?" };
  }
  resetClock();
  return { ok: true, license: storedFrom(token, payload) };
}

// ── re-check ─────────────────────────────────────────────────────────

type CheckResult =
  | { kind: "active"; license: StoredLicense }
  | { kind: "denied"; message: string }
  | { kind: "offline" };

async function checkOnServer(license: StoredLicense, timeoutMs: number): Promise<CheckResult> {
  const reply = await post("/api/check", { token: license.token, deviceId: getDeviceId() }, timeoutMs);
  if (!reply) return { kind: "offline" };
  const status = reply.data.status;
  if (status === "active" && typeof reply.data.token === "string") {
    const payload = verifyToken(reply.data.token, LICENSE_PUBLIC_KEY);
    if (payload && payload.id === license.id && payload.deviceId === getDeviceId()) {
      resetClock();
      return { kind: "active", license: storedFrom(reply.data.token, payload, license) };
    }
    return { kind: "offline" }; // unverifiable answer → treat like no answer
  }
  if (status === "revoked") return { kind: "denied", message: "This ID-pass was revoked." };
  if (status === "expired") return { kind: "denied", message: `Your ${PLANS[license.plan].label} has expired.` };
  if (status === "device") return { kind: "denied", message: "This ID-pass is already used on another phone." };
  if (status === "unknown") return { kind: "denied", message: "This ID-pass is no longer valid." };
  return { kind: "offline" };
}

export type GateResult =
  | { kind: "ok"; license: StoredLicense }
  | { kind: "login"; message: string }
  | { kind: "locked"; message: string };

/** Decides whether a stored pass may open the app right now. */
export async function apkGate(license: StoredLicense): Promise<GateResult> {
  const payload = verifyToken(license.token, LICENSE_PUBLIC_KEY);
  if (!payload || payload.id !== license.id || payload.deviceId !== getDeviceId()) {
    return { kind: "login", message: "Please log in again." };
  }
  const now = Date.now();
  if (payload.expiresAt && now >= Date.parse(payload.expiresAt)) {
    return { kind: "login", message: `Your ${PLANS[payload.plan].label} has expired.` };
  }
  const rolledBack = touchClock();
  const pastGrace = now > Date.parse(payload.validUntil);
  const stale = now - (license.checkedAt ?? 0) > RECHECK_MS;

  if (rolledBack || pastGrace || stale) {
    const res = await checkOnServer(license, pastGrace || rolledBack ? 10_000 : 4_000);
    if (res.kind === "active") {
      saveLicense(res.license);
      return { kind: "ok", license: res.license };
    }
    if (res.kind === "denied") return { kind: "login", message: res.message };
    if (rolledBack || pastGrace) {
      return {
        kind: "locked",
        message: rolledBack
          ? "Your phone's clock looks wrong. Connect to the internet to verify your ID-pass."
          : "Connect to the internet to verify your ID-pass (needed once in a while).",
      };
    }
  }
  return { kind: "ok", license };
}

let lastBackground = 0;

/** Called while the app is open: picks up a revoke as soon as the phone is online. */
export async function backgroundLicenseCheck() {
  if (!SERVER_MODE || Date.now() - lastBackground < BG_THROTTLE_MS) return;
  lastBackground = Date.now();
  const stored = loadLicense();
  if (!stored?.token) return;
  const res = await checkOnServer(stored, 8_000);
  if (res.kind === "active") {
    saveLicense(res.license);
    return;
  }
  if (res.kind === "denied") {
    setLoginMessage(res.message);
    clearLicense();
    window.location.reload();
    return;
  }
  const payload = verifyToken(stored.token, LICENSE_PUBLIC_KEY);
  if (!payload || Date.now() > Date.parse(payload.validUntil)) window.location.reload(); // → locked screen
}
