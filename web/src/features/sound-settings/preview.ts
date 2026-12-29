import { BIG_TRADE_CLIP_SEC, clipOf, clipSeconds, MAX_CLIP_SEC, type SoundClip } from "../../lib/sound/clip";
import { speak, stopSpeech } from "../../lib/sound/speech";
import { createTonePlayer, type ToneStep } from "../../lib/sound/tonePlayer";
import { createValueStore } from "../../lib/valueStore";
import { isBigTradeEvent, masterGain, type SoundChoice, type SoundEvent } from "../../persist/soundPrefs";
import { reachedSentence } from "../../stores/alertSound";
import { CHAT_SOUND_TONES } from "../../stores/chatSound";
import { acceptedSentence, filledSentence } from "../../stores/fillSpeech";
import { ORDER_SOUND_TONES } from "../../stores/orderSound";
import { clipKeyOf, loadClip } from "../../stores/soundClips";
import { soundGainOf } from "../../stores/eventSound";
import { TRADE_SOUND_TONES } from "../../stores/tradeSoundGate";
import { useUiStore } from "../../stores/ui";

const SAMPLE_NAME = "삼성전자";
const SAMPLE_PRICE = { "alert-up": 70_700, "alert-down": 69_500 } as const;

export interface PlayingClip {
  readonly key: string;
  readonly turn: number;
  readonly seconds: number;
}

export const playingClip = createValueStore<PlayingClip | null>(null);

const player = createTonePlayer();
const baseClips = new Map<SoundEvent, Promise<SoundClip | null>>();
let turn = 0;

const BASE_TONES: Partial<Record<SoundEvent, readonly ToneStep[]>> = { ...ORDER_SOUND_TONES, "big-buy": TRADE_SOUND_TONES.buy, "big-sell": TRADE_SOUND_TONES.sell, chat: CHAT_SOUND_TONES };

async function renderBase(steps: readonly ToneStep[]): Promise<SoundClip | null> {
  const clip = clipOf(await (await import("../../lib/sound/voices")).renderTones(steps));
  return clip === null ? null : { ...clip, gain: 1 };
}

export function clipFor(event: SoundEvent, choice: SoundChoice): Promise<SoundClip | null> {
  const key = clipKeyOf(event, choice);
  if (key !== null) return loadClip(key);
  const ready = baseClips.get(event) ?? renderBase(BASE_TONES[event]!).catch(() => null);
  baseClips.set(event, ready);
  return ready;
}

export const waveKeyOf = (event: SoundEvent, choice: SoundChoice): string => clipKeyOf(event, choice) ?? `base:${event}`;

export function sampleSentence(event: SoundEvent): string {
  if (event === "buy-accepted" || event === "sell-accepted") return acceptedSentence(SAMPLE_NAME, event === "buy-accepted" ? "buy" : "sell");
  if (event === "alert-up" || event === "alert-down") return reachedSentence(SAMPLE_NAME, SAMPLE_PRICE[event]);
  return filledSentence(SAMPLE_NAME, "buy");
}

export function stopPreview(): void {
  turn += 1;
  player.stop();
  stopSpeech("preview");
  playingClip.set(null);
}

function start(key: string, clip: SoundClip, gain: number, maxSec: number): number {
  const seconds = Math.min(clipSeconds(clip), maxSec);
  if (gain > 0) player.playClip(clip, { gain, maxSec });
  playingClip.set({ key, turn, seconds });
  return seconds;
}

export async function previewChoice(event: SoundEvent, choice: SoundChoice): Promise<number> {
  stopPreview();
  player.prime();
  const mine = turn;
  const clip = await clipFor(event, choice);
  if (clip === null || mine !== turn) return 0;
  return start(waveKeyOf(event, choice), clip, soundGainOf(event), isBigTradeEvent(event) ? BIG_TRADE_CLIP_SEC : MAX_CLIP_SEC);
}

export function previewEvent(event: SoundEvent): void {
  const { sounds } = useUiStore.getState().prefs;
  const { choice } = sounds.events[event];
  if (choice !== "speech") {
    void previewChoice(event, choice);
    return;
  }
  stopPreview();
  player.prime();
  speak({ topic: "preview", sentence: sampleSentence(event), rate: sounds.speechRate, volume: soundGainOf(event, sounds), onSilent: () => void previewChoice(event, "base") });
}

export function previewClip(key: string, clip: SoundClip): void {
  stopPreview();
  player.prime();
  start(key, clip, masterGain(useUiStore.getState().prefs.sounds.master), MAX_CLIP_SEC);
}
