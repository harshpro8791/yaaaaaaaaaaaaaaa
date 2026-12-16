# Habits · Laptop licence server

Is server ka kaam: **pass banana, activate karna aur revoke karna.** App me koi secret nahi hota.
Laptop band ho to bhi app chalta hai: users ko har **7 din me ek baar** server se judna padta hai
(isse kam me laptop wapas on ho gaya to unko pata bhi nahi chalega).

- Login (pehli baar): internet + laptop ON zaroori.
- Uske baad: offline chalta hai, jab bhi phone online ho pass auto-check hota hai.
- Revoke: user ke phone ko **agli baar online hone par** lock kar deta hai (offline wale ko 7 din tak).
- Ek pass = ek phone (admin "Reset phone" se badal sakta hai).

## Ek baar ka setup

1. **Node.js** install karo (nodejs.org → LTS).
2. **Free fixed URL** lo (laptop ko internet pe dikhane ke liye). Sabse aasan: **ngrok**
   - ngrok.com pe free account → Dashboard → *Domains* → free static domain banao
     (jaise `my-habits.ngrok-free.app`) → ngrok install karke dashboard wala `authtoken` command chalao.
   - (Apna domain Cloudflare pe ho to *Cloudflare Tunnel* bhi chalega.)
   - Quick tunnel (`trycloudflare.com`) mat lo: uska URL har baar badalta hai, app toot jaayega.
3. Project folder me terminal kholo aur chalao:
   ```
   node server/setup.mjs https://my-habits.ngrok-free.app
   ```
   Ye signing keys banata hai (aapke user folder me `habits-license-data/keys.json`, project ke bahar) aur `src/lib/license-config.ts` me URL + public key likh deta hai.
4. Sirf `src/lib/license-config.ts` GitHub pe upload karo (purani file replace) aur APK build karo.
   Keys project ke bahar rehti hain, to galti se upload nahi hongi.

## Roz ka kaam

1. `server/start.bat` double-click (window khuli rehne do).
2. Doosri terminal me tunnel chalao, jaise: `ngrok http --url=my-habits.ngrok-free.app 8787`
   (exact command ngrok dashboard me dikhta hai).
3. Admin panel: **http://localhost:8787** (sirf isi laptop pe khulta hai, tunnel se nahi).
   Wahan pass banao, "Copy login" se ID + password bhejo, Revoke / Restore / Reset phone / Delete.

## Dhyan rakho

- `habits-license-data` folder (user folder me) ka backup rakho (`keys.json` + `passes.json`). **keys.json kho gayi to sabko naye pass dene padenge.**
- Offline grace badalna ho: `set GRACE_DAYS=3` phir server chalao. Ek pass ko kai phones pe chalane do: `set BIND_DEVICE=0`.
- Phone ki app data clear ya uninstall karne par wo "naya phone" ban jaata hai → admin se **Reset phone** dabao.
- Jab tak `license-config.ts` khali hai, APK purane offline mode me chalta hai (revoke nahi hota).

---

## Laptop ki jagah phone pe (Termux)

Laptop na chalana ho to server phone pe bhi chalta hai (bas Node chahiye, kuch install nahi karna).
Sach ye hai ki phone laptop se kam bharosemand hai: Android background apps ko band kar deta hai, aur phone ko on + net pe rakhna padta hai.
Par 7 din ka grace hai, to Termux band bhi ho gaya to users ko turant farak nahi padta; bas wapas kholna hai.

1. **Termux** install karo (F-Droid wala; Play Store wala purana hai). Phir:
   ```
   pkg update
   pkg install nodejs unzip
   termux-setup-storage
   ```
2. `habits-server-only.zip` phone ki Download me rakho, phir Termux me:
   ```
   cd ~
   unzip ~/storage/downloads/habits-server-only.zip
   cd server
   node setup.mjs https://my-habits.ngrok-free.app
   ```
   Ye 2 lines print karega. GitHub pe `src/lib/license-config.ts` kholke bilkul wahi 2 lines paste karo, phir APK build karo.
3. **Server chalao:** `sh start.sh`  (ye phone ko jaga ke rakhta hai)
4. **Tunnel:** Termux me nayi session kholo (screen ko left se swipe karo → *New session*).
   ngrok ke dashboard me *Linux (ARM64)* download wala link milta hai: use `wget` se download karke `tar -xzf` karo, phir
   `./ngrok http --url=my-habits.ngrok-free.app 8787`
5. **Admin panel:** phone ke browser me `http://localhost:8787`.
6. **Android settings:** Termux ko *Battery → Unrestricted* karo, aur Termux ki notification me *Acquire wakelock* on rakho. Phone charging pe rakho.

Data (`habits-license-data`) Termux ke home folder me bantaa hai. Uska backup rakhna (`keys.json` + `passes.json`).
