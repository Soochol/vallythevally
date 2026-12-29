import { BIG_TRADE_CLIP_SEC, MAX_CLIP_SEC } from "../lib/sound/clip";
import { isTradeHighlightSoundEnabled } from "../layout/windows/tradeHighlight";
import { hasKoreanVoice } from "../lib/sound/speech";
import type { TonePlayer, TonePlayOptions, ToneStep } from "../lib/sound/tonePlayer";
import { eventGain, isBigTradeEvent, masterGain, type SoundEvent, type SoundPrefs } from "../persist/soundPrefs";
import { clipKeyOf, loadClip, preloadChosenClips, readyClip } from "./soundClips";
import { useUiStore } from "./ui";

const ORDER_EVENTS = ["buy-accepted", "sell-accepted", "filled"] as const satisfies readonly SoundEvent[];
const BIG_TRADE_EVENTS = ["big-buy", "big-sell"] as const satisfies readonly SoundEvent[];
const CHAT_EVENTS = ["chat"] as const satisfies readonly SoundEvent[];

const soundPrefs = (): SoundPrefs => useUiStore.getState().prefs.sounds;

export function soundGainOf(event: SoundEvent, sounds: SoundPrefs = soundPrefs()): number {
  return masterGain(sounds.master) * eventGain(sounds.events[event].volume);
}

const audibleEvents = (): readonly SoundEvent[] => {
  const { orderSettings, tradeHighlight, sounds } = useUiStore.getState().prefs;
  return [...(orderSettings.sound ? ORDER_EVENTS : []), ...(isTradeHighlightSoundEnabled(tradeHighlight) ? BIG_TRADE_EVENTS : []), ...(sounds.chat === "off" ? [] : CHAT_EVENTS)];
};

function warmUp(sounds: SoundPrefs): void {
  preloadChosenClips(sounds, audibleEvents());
  if (Object.values(sounds.events).some((sound) => sound.choice === "speech")) hasKoreanVoice();
}

export function keepChosenClipsReady(): () => void {
  warmUp(soundPrefs());
  return useUiStore.subscribe((state, prev) => {
    const { sounds, orderSettings, tradeHighlight } = state.prefs;
    if (sounds !== prev.prefs.sounds || orderSettings !== prev.prefs.orderSettings || tradeHighlight !== prev.prefs.tradeHighlight) warmUp(sounds);
  });
}

export const speaksEvent = (event: SoundEvent): boolean => soundPrefs().events[event].choice === "speech";

export function playEventSound(player: Pick<TonePlayer, "play" | "playClip">, event: SoundEvent, baseSteps: readonly ToneStep[], options?: TonePlayOptions): boolean {
  const sounds = soundPrefs();
  const gain = soundGainOf(event, sounds);
  if (gain === 0) return true;
  const key = clipKeyOf(event, sounds.events[event].choice);
  const clip = key === null ? null : readyClip(key);
  if (clip !== null) return player.playClip(clip, { ...options, gain, maxSec: isBigTradeEvent(event) ? BIG_TRADE_CLIP_SEC : MAX_CLIP_SEC });
  if (key !== null) void loadClip(key);
  return player.play(baseSteps, { ...options, gain });
}
