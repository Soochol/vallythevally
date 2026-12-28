import { expect, test } from "vitest";
import { isOpeningRush, maySpeak, NO_PROGRESS, parseProgress, TIP_GAP_MS, withLearned, withShown } from "./progress";

const at = (clock: string) => Date.parse(`2026-11-09T${clock}:00+09:00`);

test("10분에 하나, 하루 셋까지만 말하고 다음 날 다시 센다", () => {
  const start = at("10:00");
  let progress = withShown(NO_PROGRESS, "search-key", start);
  expect(maySpeak(progress, "undo-close", start + TIP_GAP_MS - 1)).toBe(false);
  expect(maySpeak(progress, "undo-close", start + TIP_GAP_MS)).toBe(true);
  progress = withShown(progress, "undo-close", start + TIP_GAP_MS);
  progress = withShown(progress, "minute-keys", start + 2 * TIP_GAP_MS);
  expect(maySpeak(progress, "pick-date", start + 3 * TIP_GAP_MS)).toBe(false);
  expect(maySpeak(progress, "pick-date", start + 24 * 3_600_000)).toBe(true);
});

test("같은 도움말은 두 번까지, 익힌 것은 말하지 않는다", () => {
  const start = at("10:00");
  const day = 24 * 3_600_000;
  const once = withShown(NO_PROGRESS, "search-key", start);
  expect(maySpeak(once, "search-key", start + day)).toBe(true);
  expect(maySpeak(withShown(once, "search-key", start + day), "search-key", start + 2 * day)).toBe(false);
  expect(maySpeak(withLearned(NO_PROGRESS, "search-key"), "search-key", start)).toBe(false);
});

test("08:50부터 09:10 전까지는 쉰다", () => {
  expect(["08:49", "08:50", "09:09", "09:10"].map((clock) => isOpeningRush(at(clock)))).toEqual([false, true, true, false]);
  expect(maySpeak(NO_PROGRESS, "search-key", at("09:00"))).toBe(false);
});

test("깨진 저장값과 모르는 도움말은 버린다", () => {
  expect(parseProgress("x")).toEqual(NO_PROGRESS);
  expect(parseProgress({ learned: ["search-key", "gone"], shown: { "undo-close": 1, gone: 2, "pick-date": "a" }, shownToday: -1 }))
    .toEqual({ ...NO_PROGRESS, learned: ["search-key"], shown: { "undo-close": 1 } });
});
