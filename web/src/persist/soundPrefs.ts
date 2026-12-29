import { VOICE_IDS, type VoiceId } from "../lib/sound/voiceIds";

export type MySoundChoice = `my:${string}`;
export type SoundChoice = "base" | "speech" | VoiceId | MySoundChoice;

export const SOUND_EVENTS = ["buy-accepted", "sell-accepted", "filled", "big-buy", "big-sell", "alert-up", "alert-down", "chat"] as const;
export type SoundEvent = (typeof SOUND_EVENTS)[number];

export interface EventSound {
  readonly choice: SoundChoice;
  readonly volume: number;
}

export const SPEECH_RATES = [1, 1.2, 1.5] as const;
export type SpeechRate = (typeof SPEECH_RATES)[number];

export type AlertRepeat = "once" | "until-seen";

export const CHAT_SOUND_SCOPES = ["off", "calls", "all"] as const;
export type ChatSoundScope = (typeof CHAT_SOUND_SCOPES)[number];

export interface SoundPrefs {
  readonly master: number;
  readonly speechRate: SpeechRate;
  readonly priceAlert: boolean;
  readonly alertRepeat: AlertRepeat;
  readonly chat: ChatSoundScope;
  readonly events: Readonly<Record<SoundEvent, EventSound>>;
}

export const DEFAULT_MASTER = 70;
export const MAX_EVENT_VOLUME = 200;
export const EVENT_VOLUME_STEP = 5;

export const DEFAULT_EVENT_SOUND: EventSound = Object.freeze({ choice: "base", volume: 100 });

export const DEFAULT_EVENT_SOUNDS: Readonly<Record<SoundEvent, EventSound>> = Object.freeze(
  Object.fromEntries(SOUND_EVENTS.map((event) => [event, DEFAULT_EVENT_SOUND])) as Record<SoundEvent, EventSound>,
);

export const DEFAULT_SOUND_PREFS: SoundPrefs = Object.freeze({
  master: DEFAULT_MASTER,
  speechRate: 1.2,
  priceAlert: true,
  alertRepeat: "once",
  chat: "calls",
  events: DEFAULT_EVENT_SOUNDS,
});

const MY_SOUND_PREFIX = "my:";

export const isBigTradeEvent = (event: SoundEvent): boolean => event === "big-buy" || event === "big-sell";
export const canSpeak = (event: SoundEvent): boolean => !isBigTradeEvent(event) && event !== "chat";
export const mySoundChoice = (id: string): MySoundChoice => `my:${id}`;
export const mySoundIdOf = (choice: SoundChoice): string | null => (choice.startsWith(MY_SOUND_PREFIX) ? choice.slice(MY_SOUND_PREFIX.length) : null);
export const isVoiceId = (value: unknown): value is VoiceId => (VOICE_IDS as readonly unknown[]).includes(value);

export const masterGain = (master: number): number => (master / DEFAULT_MASTER) ** 2;
export const eventGain = (volume: number): number => (volume / 100) ** 1.5;

export const isDefaultEventSound = ({ choice, volume }: EventSound): boolean => choice === DEFAULT_EVENT_SOUND.choice && volume === DEFAULT_EVENT_SOUND.volume;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isWholeWithin = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;

function isChoiceFor(event: SoundEvent, value: unknown): value is SoundChoice {
  if (value === "speech") return canSpeak(event);
  return value === "base" || isVoiceId(value) || (typeof value === "string" && value.startsWith(MY_SOUND_PREFIX) && value.length > MY_SOUND_PREFIX.length);
}

function parseEventSound(event: SoundEvent, raw: unknown): EventSound {
  if (!isRecord(raw)) return DEFAULT_EVENT_SOUND;
  return {
    choice: isChoiceFor(event, raw.choice) ? raw.choice : DEFAULT_EVENT_SOUND.choice,
    volume: isWholeWithin(raw.volume, MAX_EVENT_VOLUME) ? raw.volume : DEFAULT_EVENT_SOUND.volume,
  };
}

export function parseSoundPrefs(raw: unknown): SoundPrefs {
  if (!isRecord(raw)) return DEFAULT_SOUND_PREFS;
  const events = isRecord(raw.events) ? raw.events : {};
  return {
    master: isWholeWithin(raw.master, 100) ? raw.master : DEFAULT_SOUND_PREFS.master,
    speechRate: SPEECH_RATES.find((rate) => rate === raw.speechRate) ?? DEFAULT_SOUND_PREFS.speechRate,
    priceAlert: typeof raw.priceAlert === "boolean" ? raw.priceAlert : DEFAULT_SOUND_PREFS.priceAlert,
    alertRepeat: raw.alertRepeat === "until-seen" ? "until-seen" : "once",
    chat: CHAT_SOUND_SCOPES.find((scope) => scope === raw.chat) ?? DEFAULT_SOUND_PREFS.chat,
    events: Object.fromEntries(SOUND_EVENTS.map((event) => [event, parseEventSound(event, events[event])])) as Record<SoundEvent, EventSound>,
  };
}
