import { isSpeaking, speak, type SpeechTopic, stopSpeech } from "../lib/sound/speech";
import { createTonePlayer, type TonePlayer, type ToneStep } from "../lib/sound/tonePlayer";
import type { SoundEvent } from "../persist/soundPrefs";
import { formatPrice } from "../lib/format";
import { playEventSound, soundGainOf, speaksEvent } from "./eventSound";
import type { AlertSide, PriceAlert } from "./priceAlerts";
import { useUiStore } from "./ui";

export const ALERT_EVENT = { up: "alert-up", down: "alert-down" } as const satisfies Record<AlertSide, SoundEvent>;

const tones = (first: number, second: number): readonly ToneStep[] => [
  { frequency: first, delaySec: 0, durationSec: 0.18, gain: 0.14, type: "sine" },
  { frequency: second, delaySec: 0.13, durationSec: 0.32, gain: 0.16, type: "sine" },
];

export const ALERT_TONES: Readonly<Record<AlertSide, readonly ToneStep[]>> = { up: tones(659.25, 987.77), down: tones(987.77, 659.25) };

export type AlertKind = "price" | "indicator";

const players: Record<AlertKind, TonePlayer> = { price: createTonePlayer(), indicator: createTonePlayer() };
const SPEECH_TOPICS = { price: "alert", indicator: "indicator-alert" } as const satisfies Record<AlertKind, SpeechTopic>;

export const reachedSentence = (name: string, price: number): string => `${name} ${formatPrice(price, false)}원에 도달했습니다`;

const REPEAT_EVERY_MS = 4_000;
const REPEAT_TIMES = 3;

const repeating: Partial<Record<AlertKind, ReturnType<typeof setInterval>>> = {};

export type AlertCall = Pick<PriceAlert, "side" | "name" | "price"> | { readonly name: string; readonly label: string };

const kindOf = (call: AlertCall): AlertKind => ("side" in call ? "price" : "indicator");

export const alertSounding = (): boolean => Object.values(players).some((player) => player.isSounding()) || Object.values(SPEECH_TOPICS).some(isSpeaking);

function cutOff(kind: AlertKind): void {
  players[kind].stop();
  stopSpeech(SPEECH_TOPICS[kind]);
}

function playAlertSound(call: AlertCall): boolean {
  const { sounds } = useUiStore.getState().prefs;
  if (!sounds.priceAlert) return true;
  const kind = kindOf(call);
  if (kind === "price") cutOff("indicator");
  else if (alertSounding()) return false;
  const side = "side" in call ? call.side : "up";
  const event = ALERT_EVENT[side];
  const playTone = () => { if (kind === "price" || !alertSounding()) playEventSound(players[kind], event, ALERT_TONES[side]); };
  if (speaksEvent(event)) speak({ topic: SPEECH_TOPICS[kind], sentence: "side" in call ? reachedSentence(call.name, call.price) : `${call.name} ${call.label} 알림입니다`, rate: sounds.speechRate, volume: soundGainOf(event, sounds), onSilent: playTone });
  else playTone();
  return true;
}

export function soundAlert(call: AlertCall, stillUnseen: () => boolean): void {
  const kind = kindOf(call);
  clearInterval(repeating[kind]);
  let played = playAlertSound(call) ? 1 : 0;
  if (useUiStore.getState().prefs.sounds.alertRepeat !== "until-seen") return;
  repeating[kind] = setInterval(() => {
    if (played >= REPEAT_TIMES || !stillUnseen()) {
      clearInterval(repeating[kind]);
      return;
    }
    if (playAlertSound(call)) played += 1;
  }, REPEAT_EVERY_MS);
}

export function silenceAlerts(only?: AlertKind): void {
  for (const kind of only === undefined ? (["price", "indicator"] as const) : [only]) {
    clearInterval(repeating[kind]);
    cutOff(kind);
  }
}
