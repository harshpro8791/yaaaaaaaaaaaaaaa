// One-time setup, run from the project folder on the laptop:
//
//   node server/setup.mjs https://your-name.ngrok-free.app
//
// 1. creates the signing keys (in your user folder: habits-license-data/keys.json — keep private!)
// 2. writes the public key + server URL into src/lib/license-config.ts
// Then push the project to GitHub and build the APK as usual.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadOrCreateKeys } from "./keys.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const configPath = join(here, "..", "src", "lib", "license-config.ts");
const url = (process.argv[2] || "").trim().replace(/\/+$/, "");

if (url && !/^https:\/\/[^\s"']+$/.test(url)) {
  console.error('✗ The server URL must start with https://  (example: https://my-habits.ngrok-free.app)');
  process.exit(1);
}
const keys = loadOrCreateKeys();

// Only the server/ folder is here (e.g. on a phone with Termux)? Then print the two
// lines to paste into src/lib/license-config.ts on GitHub.
if (!existsSync(configPath)) {
  console.log(keys.created ? `✓ New signing keys created: ${keys.file}` : `✓ Using the existing signing keys: ${keys.file}`);
  console.log("\nProject folder not found next to server/ — that's fine.");
  console.log("On GitHub, open  src/lib/license-config.ts  and make it exactly:\n");
  console.log(`export const LICENSE_SERVER_URL = "${url}";`);
  console.log(`export const LICENSE_PUBLIC_KEY = "${keys.publicKey}";\n`);
  if (!url) console.log("⚠ You did not give the server URL — run again:  node setup.mjs https://your-url");
  console.log("Then build the APK. Keep the habits-license-data folder private and backed up.");
  process.exit(0);
}

let text = readFileSync(configPath, "utf8");
text = text.replace(/export const LICENSE_PUBLIC_KEY = ".*";/, `export const LICENSE_PUBLIC_KEY = "${keys.publicKey}";`);
if (url) text = text.replace(/export const LICENSE_SERVER_URL = ".*";/, `export const LICENSE_SERVER_URL = "${url}";`);
writeFileSync(configPath, text);

const current = /export const LICENSE_SERVER_URL = "(.*)";/.exec(text)?.[1] ?? "";
console.log(keys.created ? `✓ New signing keys created: ${keys.file}` : `✓ Using the existing signing keys: ${keys.file}`);
console.log("✓ Public key written to src/lib/license-config.ts");
console.log(current ? `✓ Server URL in the app: ${current}` : "⚠ No server URL set yet — run again:  node server/setup.mjs https://your-url");
console.log("\nNext: upload src/lib/license-config.ts to GitHub (replace the old one) and build the APK.");
console.log("Keep the habits-license-data folder (in your user folder) private and backed up — never upload it.");
