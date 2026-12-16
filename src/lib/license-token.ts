// Verifies the signed licence tokens that the laptop licence server hands out.
// Pure functions only (no app imports) so it can be unit-tested with plain node.

import nacl from "tweetnacl";

export type TokenPayload = {
  v: 1;
  id: string;
  plan: "trial" | "hunter" | "monarch";
  deviceId: string;
  activatedAt: string;
  expiresAt: string | null;
  issuedAt: string;
  /** Offline grace: the app must reach the server again before this moment. */
  validUntil: string;
};

function b64ToBytes(input: string): Uint8Array {
  const std = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = std + "=".repeat((4 - (std.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** Returns the payload only if the signature is valid for this public key. */
export function verifyToken(token: string | undefined | null, publicKeyB64: string): TokenPayload | null {
  try {
    if (!token || !publicKeyB64) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;
    const message = b64ToBytes(body);
    const signature = b64ToBytes(sig);
    const publicKey = b64ToBytes(publicKeyB64);
    if (publicKey.length !== 32 || signature.length !== 64) return null;
    if (!nacl.sign.detached.verify(message, signature, publicKey)) return null;
    const p = JSON.parse(new TextDecoder().decode(message)) as Partial<TokenPayload>;
    if (p.v !== 1 || typeof p.id !== "string" || typeof p.deviceId !== "string") return null;
    if (p.plan !== "trial" && p.plan !== "hunter" && p.plan !== "monarch") return null;
    if (!isIso(p.activatedAt) || !isIso(p.issuedAt) || !isIso(p.validUntil)) return null;
    if (p.expiresAt !== null && !isIso(p.expiresAt)) return null;
    return p as TokenPayload;
  } catch {
    return null;
  }
}
