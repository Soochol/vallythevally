const LOCAL_START_LIMIT_MS = 700;
const REMOTE_START_LIMIT_MS = 1_500;
const SENTENCE_LIMIT_MS = 15_000;
const MAX_QUEUED = 4;

export type SpeechTopic = "order" | "alert" | "indicator-alert" | "preview";

export interface SpeechRequest {
  readonly topic: SpeechTopic;
  readonly sentence: string;
  readonly rate: number;
  readonly volume: number;
  readonly onSilent: () => void;
}

interface Speaking {
  readonly topic: SpeechTopic;
  readonly leave: () => void;
}

const synthesizer = (): SpeechSynthesis | null => (typeof window === "undefined" ? null : window.speechSynthesis ?? null);

let queued: readonly SpeechRequest[] = [];
let speaking: Speaking | null = null;

export function koreanVoice(): SpeechSynthesisVoice | null {
  const voices = (synthesizer()?.getVoices() ?? []).filter((voice) => /^ko/i.test(voice.lang));
  return voices.find((voice) => voice.localService) ?? voices[0] ?? null;
}

export const hasKoreanVoice = (): boolean => koreanVoice() !== null;

export function subscribeVoices(listener: () => void): () => void {
  const synth = synthesizer();
  if (synth === null || typeof synth.addEventListener !== "function") return () => {};
  synth.addEventListener("voiceschanged", listener);
  return () => synth.removeEventListener("voiceschanged", listener);
}

function speakNext(): void {
  const [request, ...rest] = queued;
  if (speaking !== null || request === undefined) return;
  queued = rest;
  const synth = synthesizer();
  const voice = koreanVoice();
  if (synth === null || voice === null) {
    request.onSilent();
    speakNext();
    return;
  }
  const utterance = new SpeechSynthesisUtterance(request.sentence);
  utterance.lang = voice.lang;
  utterance.voice = voice;
  utterance.rate = request.rate;
  utterance.volume = Math.min(1, request.volume);
  let started = false;
  let left = false;
  const leave = () => {
    left = true;
    clearTimeout(timer);
    speaking = null;
  };
  const finish = () => {
    if (left) return;
    leave();
    if (!started) request.onSilent();
    speakNext();
  };
  const giveUp = () => {
    if (left) return;
    synth.cancel();
    finish();
  };
  let timer = setTimeout(giveUp, voice.localService ? LOCAL_START_LIMIT_MS : REMOTE_START_LIMIT_MS);
  utterance.onstart = () => {
    if (left) return;
    started = true;
    clearTimeout(timer);
    timer = setTimeout(giveUp, SENTENCE_LIMIT_MS);
  };
  utterance.onend = finish;
  utterance.onerror = finish;
  speaking = { topic: request.topic, leave };
  synth.speak(utterance);
}

export function speak(request: SpeechRequest): void {
  if (queued.length >= MAX_QUEUED) {
    request.onSilent();
    return;
  }
  queued = [...queued, request];
  speakNext();
}

export const isSpeaking = (topic: SpeechTopic): boolean => speaking?.topic === topic || queued.some((request) => request.topic === topic);

export function stopSpeech(topic: SpeechTopic): void {
  queued = queued.filter((request) => request.topic !== topic);
  if (speaking?.topic !== topic) return;
  speaking.leave();
  synthesizer()?.cancel();
  speakNext();
}
