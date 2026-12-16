"use client";

// Native helpers for the Android app (Capacitor). Everything is a no-op on
// the web, and plugins are loaded lazily so the web bundle stays small.

import { nextRing, type AlarmConfig } from "@/lib/alarm";
import { randomMentorQuote } from "@/lib/quotes";

export const IS_APK = process.env.NEXT_PUBLIC_APP_MODE === "apk";

// ── Camera cutout → decides whether the Focus Island is shown ─────────

type CutoutRect = { left: number; top: number; right: number; bottom: number };
export type CutoutKind = "punch-hole" | "notch" | "none" | "unknown";
export type CutoutInfo = { kind: CutoutKind; centerX: number };

/**
 * Punch-hole cameras are round holes that float below the screen edge (or a
 * corner "pill" of two holes). Waterdrop / wide notches are centred, wider
 * than tall and attached to the top edge.
 */
export function classifyCutout(rects: CutoutRect[], screenWidth: number): CutoutInfo {
  const top = rects.filter((r) => r.top < 260 && r.right > r.left && r.bottom > r.top);
  if (top.length === 0 || screenWidth <= 0) return { kind: "none", centerX: 0.5 };
  const r = top[0];
  const w = r.right - r.left;
  const h = r.bottom - r.top;
  const ratio = w / h;
  const center = (r.left + r.right) / 2 / screenWidth;
  const centred = center > 0.4 && center < 0.6;
  const floating = r.top > 0; // a gap above it → a hole, not a notch
  const punchHole = ratio <= 1.6 || (floating && ratio <= 3) || (ratio <= 2.8 && !centred);
  return { kind: punchHole ? "punch-hole" : "notch", centerX: Math.min(0.82, Math.max(0.18, center)) };
}

function measureTopInset(): number {
  try {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;top:0;left:0;padding-top:env(safe-area-inset-top);visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
    const value = parseFloat(getComputedStyle(probe).paddingTop) || 0;
    probe.remove();
    return value;
  } catch {
    return 0;
  }
}

let cutoutPromise: Promise<CutoutInfo> | null = null;

export function getCutoutInfo(): Promise<CutoutInfo> {
  if (cutoutPromise) return cutoutPromise;
  cutoutPromise = (async (): Promise<CutoutInfo> => {
    if (IS_APK) {
      try {
        const { registerPlugin } = await import("@capacitor/core");
        const Cutout = registerPlugin<{ getCutout(): Promise<{ rects: CutoutRect[]; screenWidth: number }> }>("Cutout");
        const res = await Cutout.getCutout();
        return classifyCutout(res.rects ?? [], res.screenWidth || window.innerWidth * window.devicePixelRatio);
      } catch {
        return { kind: "unknown", centerX: 0.5 };
      }
    }
    // Web: only iPhones with a Dynamic Island report a tall top safe area (~59px).
    const inset = measureTopInset();
    return { kind: inset >= 51 ? "punch-hole" : inset > 0 ? "notch" : "none", centerX: 0.5 };
  })();
  return cutoutPromise;
}

export type IslandMode = "auto" | "always" | "off";
const ISLAND_KEY = "habits-island-mode";
export const ISLAND_EVENT = "habits-island-mode";

export function getIslandMode(): IslandMode {
  try {
    const v = localStorage.getItem(ISLAND_KEY);
    return v === "always" || v === "off" ? v : "auto";
  } catch {
    return "auto";
  }
}

export function setIslandMode(mode: IslandMode) {
  try {
    localStorage.setItem(ISLAND_KEY, mode);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(ISLAND_EVENT));
}

// ── Local notifications (work while the app is closed, no internet) ───

async function notifications() {
  const { LocalNotifications } = await import("@capacitor/local-notifications");
  return LocalNotifications;
}

const PERM_KEY = "habits-native-notify";
/** Fired after the notification permission question was answered, so schedules can be (re)built. */
export const NATIVE_PERM_EVENT = "habits-native-perm";
const QUOTE_DAYS = 14; // quotes keep coming for two weeks even if the app is not opened
const QUOTE_IDS = Array.from({ length: QUOTE_DAYS * 3 }, (_, i) => 1000 + i);
const REMINDER_IDS = Array.from({ length: 7 }, (_, i) => 2000 + i);
const ALARM_IDS = Array.from({ length: 10 }, (_, i) => 3000 + i); // rings again every minute for 10 min
const TEST_ID = 4000;
const CH_NUDGE = "habits-nudges";
const CH_ALARM = "habits-alarm";

export function nativeNotifyGranted(): boolean {
  try {
    return localStorage.getItem(PERM_KEY) === "granted";
  } catch {
    return false;
  }
}

/** The real, current Android permission (the user may change it in system settings any time). */
async function permissionGranted(): Promise<boolean> {
  if (!IS_APK) return false;
  try {
    const perm = await (await notifications()).checkPermissions();
    const ok = perm.display === "granted";
    try {
      localStorage.setItem(PERM_KEY, ok ? "granted" : "denied");
    } catch {
      /* ignore */
    }
    return ok;
  } catch {
    return nativeNotifyGranted();
  }
}

let channelsReady: Promise<void> | null = null;

/** Android 8+: importance and sound live on the channel. Quotes are HIGH, the alarm is MAX with its own sound. */
function ensureChannels(): Promise<void> {
  if (!channelsReady) {
    channelsReady = (async () => {
      try {
        const ln = await notifications();
        await ln
          .createChannel({
            id: CH_NUDGE,
            name: "Quotes & reminders",
            description: "Mentor quotes and your daily habit reminder",
            importance: 4,
            visibility: 1,
            vibration: true,
          })
          .catch(() => undefined);
        await ln
          .createChannel({
            id: CH_ALARM,
            name: "Wake-up alarm",
            description: "Rings until you open the app and finish your mission",
            importance: 5,
            visibility: 1,
            sound: "alarm.wav",
            vibration: true,
            lights: true,
          })
          .catch(() => undefined);
      } catch {
        /* ignore */
      }
    })();
  }
  return channelsReady;
}

export async function requestNativeNotifications(exactAlarm = false): Promise<boolean> {
  if (!IS_APK) return false;
  let granted = false;
  try {
    const ln = await notifications();
    let perm = await ln.checkPermissions();
    if (perm.display !== "granted") perm = await ln.requestPermissions();
    granted = perm.display === "granted";
    localStorage.setItem(PERM_KEY, granted ? "granted" : "denied");
    if (granted) await ensureChannels();
    if (granted && exactAlarm) {
      try {
        const exact = await ln.checkExactNotificationSetting();
        if (exact.exact_alarm !== "granted") await ln.changeExactNotificationSetting();
      } catch {
        /* older Android: exact alarms allowed by default */
      }
    }
  } catch {
    granted = false;
  }
  try {
    window.dispatchEvent(new Event(NATIVE_PERM_EVENT)); // → schedules are rebuilt with the new permission
  } catch {
    /* ignore */
  }
  return granted;
}

async function cancel(ids: number[]) {
  const ln = await notifications();
  await ln.cancel({ notifications: ids.map((id) => ({ id })) }).catch(() => undefined);
}

async function clearDelivered(ids: number[]) {
  const ln = await notifications();
  await ln.removeDeliveredNotificationsById({ ids }).catch(() => undefined);
}

/** 3 mentor quotes a day for the next two weeks. */
export async function scheduleNativeQuotes(enabled: boolean) {
  if (!IS_APK) return;
  try {
    await cancel(QUOTE_IDS);
    if (!enabled || !(await permissionGranted())) return;
    await ensureChannels();
    const items = [];
    const now = Date.now();
    for (let d = 0; d < QUOTE_DAYS && items.length < QUOTE_IDS.length; d += 1) {
      for (const hour of [10, 15, 19]) {
        const at = new Date();
        at.setDate(at.getDate() + d);
        at.setHours(hour, Math.floor(Math.random() * 50), 0, 0);
        if (at.getTime() <= now + 60_000) continue;
        const { mentor, quote } = randomMentorQuote();
        items.push({
          id: QUOTE_IDS[items.length],
          title: `${mentor.name} · ${mentor.title}`,
          body: quote,
          largeBody: quote,
          channelId: CH_NUDGE,
          isExactNotification: false,
          schedule: { at, allowWhileIdle: true },
        });
        if (items.length >= QUOTE_IDS.length) break;
      }
    }
    if (items.length) await (await notifications()).schedule({ notifications: items });
  } catch {
    /* ignore */
  }
}

/** 8 PM reminder: today's pending habits, then a daily nudge for the next week. */
export async function scheduleNativeReminder(pendingNames: string[], enabled: boolean) {
  if (!IS_APK) return;
  try {
    await cancel(REMINDER_IDS);
    if (!enabled || !(await permissionGranted())) return;
    await ensureChannels();
    const items = [];
    for (let d = 0; d < REMINDER_IDS.length; d += 1) {
      const at = new Date();
      at.setDate(at.getDate() + d);
      at.setHours(20, 0, 0, 0);
      if (at.getTime() <= Date.now()) continue;
      if (d === 0 && pendingNames.length === 0) continue;
      const names = pendingNames.slice(0, 2).join(", ") + (pendingNames.length > 2 ? ` +${pendingNames.length - 2} more` : "");
      items.push({
        id: REMINDER_IDS[d],
        title: d === 0 ? `🔥 ${pendingNames.length} habit${pendingNames.length === 1 ? "" : "s"} still pending` : "🔥 Don't break your streak",
        body: d === 0 ? `${names} — finish before midnight or face a penalty quest.` : "Open habits. and clear today's quests before midnight.",
        channelId: CH_NUDGE,
        isExactNotification: false,
        schedule: { at, allowWhileIdle: true },
      });
    }
    if (items.length) await (await notifications()).schedule({ notifications: items });
  } catch {
    /* ignore */
  }
}

/**
 * Wake-up alarm that works with the app closed: a loud exact notification on its own
 * alarm channel that repeats every minute for 10 minutes. Opening the app stops it
 * (see stopNativeAlarm) and starts the in-app mission.
 */
export async function scheduleNativeAlarm(cfg: AlarmConfig | null, overrideAt?: Date) {
  if (!IS_APK) return;
  try {
    await cancel(ALARM_IDS);
    await clearDelivered(ALARM_IDS);
    if (!overrideAt && !cfg?.enabled) return;
    if (!(await permissionGranted())) return;
    const first = overrideAt ?? (cfg ? nextRing(cfg) : null);
    if (!first) return;
    await ensureChannels();
    const label = `${String(first.getHours()).padStart(2, "0")}:${String(first.getMinutes()).padStart(2, "0")}`;
    const notificationsList = ALARM_IDS.map((id, i) => ({
      id,
      title: i === 0 ? "⏰ Wake up, hunter!" : "⏰ Still sleeping? Wake up!",
      body: `It's ${label}. Open the app and finish your mission to stop the alarm.`,
      channelId: CH_ALARM,
      sound: "alarm.wav",
      ongoing: true,
      autoCancel: false,
      isExactNotification: true,
      schedule: { at: new Date(first.getTime() + i * 60_000), allowWhileIdle: true },
      extra: { alarm: true },
    }));
    await (await notifications()).schedule({ notifications: notificationsList });
  } catch {
    /* ignore */
  }
}

/** Silence the alarm: drop the repeats that have not fired yet and remove the ones on screen. */
export async function stopNativeAlarm() {
  if (!IS_APK) return;
  try {
    await cancel(ALARM_IDS);
    await clearDelivered(ALARM_IDS);
  } catch {
    /* ignore */
  }
}

/** "Does it really work with the app closed?" — a notification in `seconds` seconds. */
export async function testNativeNotification(seconds = 15): Promise<"sent" | "denied" | "error"> {
  if (!IS_APK) return "error";
  try {
    if (!(await requestNativeNotifications())) return "denied";
    await ensureChannels();
    await (await notifications()).schedule({
      notifications: [
        {
          id: TEST_ID,
          title: "✅ Test notification",
          body: "Notifications work even when the app is closed.",
          channelId: CH_NUDGE,
          isExactNotification: false,
          schedule: { at: new Date(Date.now() + seconds * 1000), allowWhileIdle: true },
        },
      ],
    });
    return "sent";
  } catch {
    return "error";
  }
}

/** Fires when the user taps the alarm notification. */
export function onNativeAlarmTap(callback: () => void): () => void {
  if (!IS_APK) return () => undefined;
  let remove: (() => void) | null = null;
  let disposed = false;
  void notifications()
    .then((ln) =>
      ln.addListener("localNotificationActionPerformed", (action) => {
        if ((action.notification?.extra as { alarm?: boolean } | undefined)?.alarm) callback();
      }),
    )
    .then((handle) => {
      if (disposed) void handle.remove();
      else remove = () => void handle.remove();
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    remove?.();
  };
}

// ── Status-bar icon colour follows the app theme ───────────────────────

export async function setNativeBarStyle(mode: "dark" | "light") {
  if (!IS_APK) return;
  try {
    const { SystemBars, SystemBarsStyle } = await import("@capacitor/core");
    await SystemBars.setStyle({ style: mode === "light" ? SystemBarsStyle.Light : SystemBarsStyle.Dark });
  } catch {
    /* older shell */
  }
}

// ── Files: save/share a backup (downloads don't exist inside an APK) ──

export async function shareFileNative(name: string, text: string): Promise<boolean> {
  if (!IS_APK) return false;
  try {
    const { Directory, Encoding, Filesystem } = await import("@capacitor/filesystem");
    const { Share } = await import("@capacitor/share");
    const file = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title: name, url: file.uri, dialogTitle: "Save your habits backup" });
    return true;
  } catch {
    return false;
  }
}
