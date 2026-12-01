import { describe, expect, test } from "vitest";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import fixture from "./frames.fixture.json";
import { FrameDecodeError, decodeFeedFrame, encodeFeedFrame } from "./frame";

const cases = fixture as { name: string; hex: string; frame: FeedFrame }[];

const unhex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

describe("허브 이진 프레임", () => {
  test.each(cases.map((c) => [c.name, c] as const))("%s는 Rust와 같은 바이트로 읽고 쓴다", (_, c) => {
    expect(decodeFeedFrame(unhex(c.hex))).toEqual(c.frame);
    expect(hex(encodeFeedFrame(c.frame))).toBe(c.hex);
  });

  test("ArrayBuffer 조각에서도 읽는다", () => {
    const bytes = unhex(cases[0]!.hex);
    const padded = new Uint8Array(bytes.length + 4);
    padded.set(bytes, 2);
    expect(decodeFeedFrame(padded.subarray(2, 2 + bytes.length))).toEqual(cases[0]!.frame);
  });

  test("잘리거나 꼬리가 남거나 모르는 값이면 거절한다", () => {
    const bytes = unhex(cases[0]!.hex);
    expect(() => decodeFeedFrame(bytes.subarray(0, bytes.length - 1))).toThrow(FrameDecodeError);
    expect(() => decodeFeedFrame(Uint8Array.from([...bytes, 0]))).toThrow(FrameDecodeError);
    for (const [at, value] of [[0, 1], [0, 3], [1, 3], [2, 5], [3, 3]] as const) {
      const bad = Uint8Array.from(bytes);
      bad[at] = value;
      expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
    }
  });

  test("호가 단 수가 10을 넘으면 거절한다", () => {
    const book = cases.find((c) => c.name === "book-snapshot-combined")!;
    const bad = unhex(book.hex);
    bad[40] = 11;
    expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
  });
});
