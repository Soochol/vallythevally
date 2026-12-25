import { describe, expect, it } from "vitest";
import { audioBufferOf } from "./audioBuffer.testkit";
import { clipOf, clipSeconds, cutClip } from "./clip";

const silence = (count: number): number[] => Array.from({ length: count }, () => 0);
const tone = (count: number, level: number): number[] => Array.from({ length: count }, (_, i) => (i % 2 === 0 ? level : -level));

describe("소리 자르기와 크기 맞추기", () => {
  it("앞뒤 조용한 부분을 뺀 구간을 쓴다", () => {
    const clip = clipOf(audioBufferOf([...silence(100), ...tone(200, 0.4), ...silence(300)]))!;
    expect(clip.startSec).toBeCloseTo(0.1);
    expect(clip.endSec).toBeCloseTo(0.3);
    expect(clipSeconds(clip)).toBeCloseTo(0.2);
  });

  it("조용한 파일과 큰 파일이 같은 크기로 들린다", () => {
    const quiet = clipOf(audioBufferOf(tone(400, 0.05)))!;
    const loud = clipOf(audioBufferOf(tone(400, 0.9)))!;
    expect(quiet.gain * 0.05).toBeCloseTo(loud.gain * 0.9);
  });

  it("소리가 없는 파일은 쓰지 않는다", () => {
    expect(clipOf(audioBufferOf(silence(100)))).toBeNull();
  });

  it("구간을 바꾸면 그 구간의 크기로 다시 맞춘다", () => {
    const whole = clipOf(audioBufferOf([...tone(300, 0.1), ...tone(300, 0.8)]))!;
    expect(cutClip(whole, 0, 0.3).gain).toBeGreaterThan(cutClip(whole, 0.3, 0.6).gain);
  });
});
