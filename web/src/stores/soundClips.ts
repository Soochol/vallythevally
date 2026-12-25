import type { VoiceId } from "../lib/sound/voiceIds";
import { clipOf, type SoundClip } from "../lib/sound/clip";
import type { VoiceDirection } from "../lib/sound/voices";
import { isVoiceId, mySoundIdOf, type SoundChoice, type SoundEvent, type SoundPrefs } from "../persist/soundPrefs";

export type ClipKey = `${VoiceId}:${VoiceDirection}` | `my:${string}`;

export const ALERT_BASE_VOICE: VoiceId = "glass";

const DOWNWARD_EVENTS: ReadonlySet<SoundEvent> = new Set(["sell-accepted", "big-sell", "alert-down"]);

const clips = new Map<ClipKey, SoundClip>();
const loading = new Map<ClipKey, Promise<SoundClip | null>>();

export const isAlertEvent = (event: SoundEvent): boolean => event === "alert-up" || event === "alert-down";

export const directionOf = (event: SoundEvent): VoiceDirection => (DOWNWARD_EVENTS.has(event) ? "down" : "up");

export function clipKeyOf(event: SoundEvent, choice: SoundChoice): ClipKey | null {
  if (isVoiceId(choice)) return `${choice}:${directionOf(event)}`;
  const mySound = mySoundIdOf(choice);
  if (mySound !== null) return `my:${mySound}`;
  return isAlertEvent(event) ? `${ALERT_BASE_VOICE}:${directionOf(event)}` : null;
}

async function produce(key: ClipKey): Promise<SoundClip | null> {
  const mySound = mySoundIdOf(key as SoundChoice);
  if (mySound !== null) return (await import("./mySounds")).mySoundClip(mySound);
  const [voice, direction] = key.split(":") as [VoiceId, VoiceDirection];
  return clipOf(await (await import("../lib/sound/voices")).renderVoice(voice, direction));
}

export const readyClip = (key: ClipKey): SoundClip | null => clips.get(key) ?? null;

export function loadClip(key: ClipKey): Promise<SoundClip | null> {
  const ready = clips.get(key);
  if (ready !== undefined) return Promise.resolve(ready);
  const started = loading.get(key);
  if (started !== undefined) return started;
  const load = produce(key)
    .catch(() => null)
    .then((clip) => {
      if (loading.get(key) !== load) return clip;
      loading.delete(key);
      if (clip !== null) clips.set(key, clip);
      return clip;
    });
  loading.set(key, load);
  return load;
}

export function forgetClip(key: ClipKey): void {
  clips.delete(key);
  loading.delete(key);
}

export function preloadChosenClips(sounds: SoundPrefs, events: readonly SoundEvent[]): void {
  for (const event of events) {
    const { choice } = sounds.events[event];
    const key = clipKeyOf(event, choice);
    if (key !== null) void loadClip(key);
  }
}
