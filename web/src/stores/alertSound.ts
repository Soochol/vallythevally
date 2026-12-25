import { speak, stopSpeech } from "../lib/sound/speech";
import { createTonePlayer, type ToneStep } from "../lib/sound/tonePlayer";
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

const alertPlayer = createTonePlayer();

export const reachedSentence = (name: string, price: number): string => `${name} ${formatPrice(price, false)}원에 도달했습니다`;

const REPEAT_EVERY_MS = 4_000;
const REPEAT_TIMES = 3;

let repeating: ReturnType<typeof setInterval> | undefined;

function playAlertSound({ side, name, price }: AlertCall): void {
  const { sounds } = useUiStore.getState().prefs;
  if (!sounds.priceAlert) return;
  const event = ALERT_EVENT[side];
  const playTone = () => { playEventSound(alertPlayer, event, ALERT_TONES[side]); };
  if (speaksEvent(event)) speak({ topic: "alert", sentence: reachedSentence(name, price), rate: sounds.speechRate, volume: soundGainOf(event, sounds), onSilent: playTone });
  else playTone();
}

export type AlertCall = Pick<PriceAlert, "side" | "name" | "price">;

export function soundAlert(call: AlertCall, stillUnseen: () => boolean): void {
  clearInterval(repeating);
  playAlertSound(call);
  if (useUiStore.getState().prefs.sounds.alertRepeat !== "until-seen") return;
  let played = 1;
  repeating = setInterval(() => {
    if (played >= REPEAT_TIMES || !stillUnseen()) {
      clearInterval(repeating);
      return;
    }
    played += 1;
    playAlertSound(call);
  }, REPEAT_EVERY_MS);
}

export function silenceAlerts(): void {
  clearInterval(repeating);
  alertPlayer.stop();
  stopSpeech("alert");
}
