// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasKoreanVoice, speak, stopSpeech } from "./speech";

class FakeUtterance {
  voice: SpeechSynthesisVoice | null = null;
  lang = "";
  rate = 1;
  volume = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly text: string) {}
}

const voice = (name: string, lang: string, localService: boolean) => ({ name, lang, localService, voiceURI: name, default: false }) as SpeechSynthesisVoice;

describe("브라우저 음성으로 읽기", () => {
  const spoken: FakeUtterance[] = [];
  let voices: SpeechSynthesisVoice[] = [];
  const cancel = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    spoken.length = 0;
    cancel.mockClear();
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    vi.stubGlobal("speechSynthesis", { getVoices: () => voices, speak: (utterance: FakeUtterance) => spoken.push(utterance), cancel, speaking: false, pending: false });
  });
  afterEach(() => {
    stopSpeech("alert");
    stopSpeech("order");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("기기 안 한국어 음성을 인터넷 음성보다 먼저 쓴다", () => {
    voices = [voice("Google 한국의", "ko-KR", false), voice("Heami", "ko-KR", true)];
    speak({ topic: "alert", sentence: "가", rate: 1.2, volume: 3, onSilent: vi.fn() });
    expect(spoken[0]).toMatchObject({ text: "가", rate: 1.2, volume: 1, voice: { name: "Heami" } });
  });

  it("제때 시작하지 않으면 그만두고 기본 소리로 넘긴다", () => {
    voices = [voice("Google 한국의", "ko-KR", false)];
    const onSilent = vi.fn();
    speak({ topic: "alert", sentence: "가", rate: 1, volume: 1, onSilent });
    vi.advanceTimersByTime(1_499);
    expect(onSilent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onSilent).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  });

  it("시작했으면 기본 소리를 내지 않는다", () => {
    voices = [voice("Heami", "ko-KR", true)];
    const onSilent = vi.fn();
    speak({ topic: "alert", sentence: "가", rate: 1, volume: 1, onSilent });
    spoken[0]!.onstart?.();
    vi.advanceTimersByTime(5_000);
    expect(onSilent).not.toHaveBeenCalled();
  });

  it("앞 문장이 끝난 뒤에 다음 문장을 읽는다", () => {
    voices = [voice("Heami", "ko-KR", true)];
    const onSilent = vi.fn();
    speak({ topic: "alert", sentence: "가", rate: 1, volume: 1, onSilent });
    speak({ topic: "order", sentence: "나", rate: 1, volume: 1, onSilent });
    spoken[0]!.onstart?.();
    expect(spoken.map(({ text }) => text)).toEqual(["가"]);
    spoken[0]!.onend?.();
    expect(spoken.map(({ text }) => text)).toEqual(["가", "나"]);
    expect(onSilent).not.toHaveBeenCalled();
  });

  it("알림 말을 멈춰도 기다리던 주문 말은 읽는다", () => {
    voices = [voice("Heami", "ko-KR", true)];
    const onSilent = vi.fn();
    speak({ topic: "alert", sentence: "가", rate: 1, volume: 1, onSilent });
    speak({ topic: "alert", sentence: "나", rate: 1, volume: 1, onSilent });
    speak({ topic: "order", sentence: "다", rate: 1, volume: 1, onSilent });
    stopSpeech("alert");
    expect(spoken.map(({ text }) => text)).toEqual(["가", "다"]);
    spoken[0]!.onerror?.();
    expect(onSilent).not.toHaveBeenCalled();
  });

  it("끝났다는 신호가 오지 않아도 다음 문장으로 넘어간다", () => {
    voices = [voice("Heami", "ko-KR", true)];
    speak({ topic: "alert", sentence: "가", rate: 1, volume: 1, onSilent: vi.fn() });
    speak({ topic: "order", sentence: "나", rate: 1, volume: 1, onSilent: vi.fn() });
    spoken[0]!.onstart?.();
    vi.advanceTimersByTime(15_000);
    expect(spoken.map(({ text }) => text)).toEqual(["가", "나"]);
  });

  it("한국어 음성이 없으면 바로 기본 소리로 넘긴다", () => {
    voices = [voice("Samantha", "en-US", true)];
    const onSilent = vi.fn();
    expect(hasKoreanVoice()).toBe(false);
    speak({ topic: "alert", sentence: "가", rate: 1, volume: 1, onSilent });
    expect(onSilent).toHaveBeenCalledTimes(1);
  });
});
