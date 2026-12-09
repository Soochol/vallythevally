import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OLDER_LOADING_DELAY_MS, OlderFillSchedule } from "./olderFillSchedule";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => Number(setTimeout(cb, 16)));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const scheduled = () => {
  const cover = vi.fn();
  const showLoading = vi.fn();
  return { cover, showLoading, schedule: new OlderFillSchedule(cover, showLoading) };
};

test("한 프레임에 여러 번 청해도 결손은 한 번만 잰다", () => {
  const { cover, schedule } = scheduled();
  schedule.coverNextFrame();
  schedule.coverNextFrame();
  vi.advanceTimersByTime(16);
  expect(cover).toHaveBeenCalledTimes(1);
  schedule.coverNextFrame();
  vi.advanceTimersByTime(16);
  expect(cover).toHaveBeenCalledTimes(2);
});

test("불러오는 중은 지연 뒤 한 번 보이고, 취소하면 보이지 않는다", () => {
  const { showLoading, schedule } = scheduled();
  schedule.showLoadingLater();
  vi.advanceTimersByTime(OLDER_LOADING_DELAY_MS - 1);
  schedule.showLoadingLater();
  expect(showLoading).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(showLoading).toHaveBeenCalledTimes(1);
  schedule.showLoadingLater();
  schedule.cancelLoading();
  vi.advanceTimersByTime(OLDER_LOADING_DELAY_MS);
  expect(showLoading).toHaveBeenCalledTimes(1);
});

test("닫으면 예약한 것을 버리고 새로 받지 않는다", () => {
  const { cover, showLoading, schedule } = scheduled();
  schedule.coverNextFrame();
  schedule.showLoadingLater();
  schedule.dispose();
  schedule.coverNextFrame();
  schedule.showLoadingLater();
  vi.advanceTimersByTime(OLDER_LOADING_DELAY_MS);
  expect(cover).not.toHaveBeenCalled();
  expect(showLoading).not.toHaveBeenCalled();
});
