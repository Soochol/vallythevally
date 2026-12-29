import type { ChatMessageItem } from "../api/community";
import { createTonePlayer, type ToneStep } from "../lib/sound/tonePlayer";
import { alertSounding } from "./alertSound";
import { playEventSound } from "./eventSound";
import { lastOrderSoundAt } from "./orderSound";
import { useUiStore } from "./ui";

export const CHAT_SOUND_TONES: readonly ToneStep[] = [
  { frequency: 880, delaySec: 0, durationSec: 0.09, gain: 0.09, type: "sine" },
  { frequency: 1318.51, delaySec: 0.07, durationSec: 0.2, gain: 0.1, type: "sine" },
];

const CLAIM_KEY = "vally.chatSound";
const CLAIM_LOCK = "vally-chat-sound";
const REMEMBERED_IDS = 30;
const CHAT_GAP_MS = 10_000;
const CALL_GAP_MS = 1_000;
const ORDER_SOUND_MS = 1_500;
export const WATCHING_TAB_LEAD_MS = 200;

interface Claims {
  readonly ids: readonly number[];
  readonly soundedAtMs: number;
}

const NO_CLAIMS: Claims = { ids: [], soundedAtMs: 0 };

const player = createTonePlayer();
let openViews = 0;

export function noteChatView(): () => void {
  openViews += 1;
  return () => {
    openViews -= 1;
  };
}

const isWatchingChat = (): boolean => openViews > 0 && document.visibilityState === "visible";

function readClaims(): Claims {
  try {
    const raw = JSON.parse(localStorage.getItem(CLAIM_KEY) ?? "null") as Partial<Claims> | null;
    return raw !== null && Array.isArray(raw.ids) && typeof raw.soundedAtMs === "number" ? { ids: raw.ids, soundedAtMs: raw.soundedAtMs } : NO_CLAIMS;
  } catch {
    return NO_CLAIMS;
  }
}

function writeClaims(claims: Claims): void {
  try {
    localStorage.setItem(CLAIM_KEY, JSON.stringify(claims));
  } catch {
    return;
  }
}

function claimStored(id: number, gapMs: number | null): boolean {
  const { ids, soundedAtMs } = readClaims();
  if (ids.includes(id)) return false;
  const now = Date.now();
  const sounds = gapMs !== null && Math.abs(now - soundedAtMs) >= gapMs;
  writeClaims({ ids: [...ids, id].slice(-REMEMBERED_IDS), soundedAtMs: sounds ? now : soundedAtMs });
  return sounds;
}

async function claim(id: number, gapMs: number | null): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.locks) return claimStored(id, gapMs);
  return navigator.locks.request(CLAIM_LOCK, () => claimStored(id, gapMs));
}

const isOtherSoundPlaying = (): boolean => alertSounding() || Date.now() - lastOrderSoundAt() < ORDER_SOUND_MS;

export async function soundChat({ id, isMine, callsMe }: Pick<ChatMessageItem, "id" | "isMine" | "callsMe">): Promise<void> {
  const scope = useUiStore.getState().prefs.sounds.chat;
  if (isMine || scope === "off" || (scope === "calls" && !callsMe)) return;
  if (!callsMe) {
    if (isWatchingChat()) {
      await claim(id, null);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, WATCHING_TAB_LEAD_MS));
  }
  if (!player.isRunning() || isOtherSoundPlaying()) return;
  if (await claim(id, callsMe ? CALL_GAP_MS : CHAT_GAP_MS)) playEventSound(player, "chat", CHAT_SOUND_TONES);
}
