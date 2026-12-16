// Signing key for the licence tokens (Ed25519). Created once, kept in data/keys.json.
// The PRIVATE key never leaves this laptop; only the public key goes into the app.

import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Kept OUTSIDE the project folder on purpose, so the private key can never be uploaded to GitHub by accident.
export const DATA_DIR = process.env.DATA_DIR || join(homedir(), "habits-license-data");
const KEYS_FILE = join(DATA_DIR, "keys.json");

export function loadOrCreateKeys() {
  mkdirSync(DATA_DIR, { recursive: true });
  let created = false;
  if (!existsSync(KEYS_FILE)) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const der = publicKey.export({ type: "spki", format: "der" });
    const raw = der.subarray(der.length - 32); // last 32 bytes = the raw public key
    writeFileSync(
      KEYS_FILE,
      JSON.stringify(
        {
          note: "KEEP THIS FILE PRIVATE. Never upload it to GitHub. If you lose it, every user must be re-issued a pass.",
          privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
          publicKey: raw.toString("base64"),
        },
        null,
        2,
      ),
    );
    try {
      chmodSync(KEYS_FILE, 0o600);
    } catch {
      /* windows */
    }
    created = true;
  }
  const saved = JSON.parse(readFileSync(KEYS_FILE, "utf8"));
  return {
    created,
    privateKey: createPrivateKey(saved.privateKeyPem),
    publicKeyObject: createPublicKey(saved.privateKeyPem),
    publicKey: saved.publicKey, // base64 of the 32 raw bytes (goes into the app)
    file: KEYS_FILE,
  };
}
