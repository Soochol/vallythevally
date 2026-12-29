// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const played = vi.hoisted(() => ({ count: 0, otherSound: false }));

vi.mock("../lib/sound/tonePlayer", async (original) => ({
  ...(await original<typeof import("../lib/sound/tonePlayer")>()),
  createTonePlayer: () => ({ isRunning: () => true, isSounding: () => played.otherSound, lastPlayedAt: () => Number.NEGATIVE_INFINITY, prime: () => {}, stop: () => {} }),
}));
vi.mock("./eventSound", async (original) => ({
  ...(await original<typeof import("./eventSound")>()),
  playEventSound: () => {
    played.count += 1;
    return true;
  },
}));

import type { ChatSoundScope } from "../persist/soundPrefs";
import { noteChatView, soundChat, WATCHING_TAB_LEAD_MS } from "./chatSound";
import { useUiStore } from "./ui";

const plain = (id: number) => ({ id, isMine: false, callsMe: false });
const calling = (id: number) => ({ id, isMine: false, callsMe: true });
const choose = (chat: ChatSoundScope) => useUiStore.getState().setSounds((sounds) => ({ ...sounds, chat }));

async function receive(message: Parameters<typeof soundChat>[0]): Promise<number> {
  const before = played.count;
  const done = soundChat(message);
  await vi.advanceTimersByTimeAsync(WATCHING_TAB_LEAD_MS);
  await done;
  return played.count - before;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000_000 });
  localStorage.clear();
  played.count = 0;
  played.otherSound = false;
});

afterEach(() => {
  choose("calls");
  vi.useRealTimers();
});

test("부를 때만이면 나를 부른 채팅에만 소리가 난다", async () => {
  choose("calls");
  expect(await receive(plain(1))).toBe(0);
  expect(await receive(calling(2))).toBe(1);
});

test("끄면 불러도 소리가 없고, 내가 보낸 채팅에는 늘 소리가 없다", async () => {
  choose("off");
  expect(await receive(calling(1))).toBe(0);
  choose("all");
  expect(await receive({ ...plain(2), isMine: true })).toBe(0);
});

test("모든 채팅이면 보통 채팅은 10초에 한 번만 소리가 나고 부른 채팅은 그 사이에도 난다", async () => {
  choose("all");
  expect(await receive(plain(1))).toBe(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await receive(plain(2))).toBe(0);
  expect(await receive(calling(3))).toBe(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await receive(plain(4))).toBe(1);
});

test("채팅을 보고 있으면 보통 채팅에는 소리가 없고 부르면 난다", async () => {
  choose("all");
  const leave = noteChatView();
  expect(await receive(plain(1))).toBe(0);
  expect(await receive(calling(2))).toBe(1);
  leave();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await receive(plain(3))).toBe(1);
});

test("다른 탭이 먼저 맡은 채팅에는 소리를 내지 않는다", async () => {
  choose("calls");
  expect(await receive(calling(1))).toBe(1);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await receive(calling(1))).toBe(0);
});

test("가격 알림 소리가 나는 동안에는 채팅 소리를 내지 않는다", async () => {
  choose("calls");
  played.otherSound = true;
  expect(await receive(calling(1))).toBe(0);
});
