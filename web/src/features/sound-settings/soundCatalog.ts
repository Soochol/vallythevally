import type { VoiceId } from "../../lib/sound/voiceIds";
import type { ChatSoundScope, SoundEvent, SoundPrefs, SpeechRate } from "../../persist/soundPrefs";
import { mySoundIdOf } from "../../persist/soundPrefs";
import type { MySound } from "../../stores/mySounds";

export const VOICE_NAME: Readonly<Record<VoiceId, string>> = {
  glass: "유리", bell: "종", crystal: "수정", box: "오르골", xylo: "실로폰",
  wood: "나무", marimba: "마림바", drop: "물방울", harp: "하프", kalimba: "칼림바",
  beep: "신호", pop: "톡", click: "딸깍", call: "딩동", radar: "레이더",
  gong: "징", piano: "피아노", chord: "화음", coin: "동전", whistle: "휘파람",
};

export type SoundGroupId = "order" | "big-trade" | "alert" | "chat";

export interface EventRow {
  readonly event: SoundEvent;
  readonly label: string;
  readonly placeName: string;
  readonly tone: "up" | "down" | "plain";
}

export const EVENT_ROWS: Readonly<Record<SoundGroupId, readonly EventRow[]>> = {
  order: [
    { event: "buy-accepted", label: "매수 접수", placeName: "매수 접수", tone: "up" },
    { event: "sell-accepted", label: "매도 접수", placeName: "매도 접수", tone: "down" },
    { event: "filled", label: "체결", placeName: "체결", tone: "plain" },
  ],
  "big-trade": [
    { event: "big-buy", label: "매수", placeName: "큰 체결 매수", tone: "up" },
    { event: "big-sell", label: "매도", placeName: "큰 체결 매도", tone: "down" },
  ],
  alert: [
    { event: "alert-up", label: "위로 넘음", placeName: "위로 넘음", tone: "up" },
    { event: "alert-down", label: "아래로", placeName: "아래로", tone: "down" },
  ],
  chat: [{ event: "chat", label: "새 채팅", placeName: "채팅", tone: "plain" }],
};

export const SPEECH_RATE_OPTIONS = [
  { value: "1", label: "천천히" },
  { value: "1.2", label: "보통" },
  { value: "1.5", label: "빠르게" },
] as const satisfies readonly { readonly value: `${SpeechRate}`; readonly label: string }[];

export const CHAT_SOUND_OPTIONS = [
  { value: "off", label: "끄기" },
  { value: "calls", label: "부를 때만" },
  { value: "all", label: "모든 채팅" },
] as const satisfies readonly { readonly value: ChatSoundScope; readonly label: string }[];

export function choiceName(event: SoundEvent, sounds: SoundPrefs, mine: readonly MySound[]): string {
  const { choice } = sounds.events[event];
  if (choice === "base") return "기본";
  if (choice === "speech") return "말";
  const id = mySoundIdOf(choice);
  if (id === null) return VOICE_NAME[choice as VoiceId];
  return mine.find((sound) => sound.id === id)?.name ?? "이 기기에 없음";
}

export function placesUsing(choice: string, sounds: SoundPrefs): readonly string[] {
  return Object.values(EVENT_ROWS).flat().filter((row) => sounds.events[row.event].choice === choice).map((row) => row.placeName);
}

export const secondsText = (seconds: number): string => `${seconds.toFixed(seconds < 1 ? 2 : 1)}초`;
