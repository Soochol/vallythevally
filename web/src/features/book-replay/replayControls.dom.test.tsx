// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_SKIP_IDLE_MS } from "../../replay/replayEngine";
import { type ActiveTickReplayState, DEFAULT_PLAYBACK_PREFS, PHONE_SCOPE_KEY, useReplayStore } from "../../stores/replay";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { resetReplayStores } from "../../test/replayFixtures";
import { PhoneTickReplayScrubber } from "./PhoneReplayBar";
import { REPLAY_REASON } from "./replay";
import {
  hasActiveReplayOption,
  parseJumpClockSec,
  sessionPillFor,
  speedChipLabel,
  tickScrubOverlayFor,
} from "./replayControls";
import { useTickReplayScrubber } from "./useTickReplayScrubber";

beforeEach(() => {
  installDomShims();
  useServerModeStore.setState({ kind: "public" });
  resetReplayStores();
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("replayControls helpers", () => {
  test("sessionPillFor, speedChipLabel, parseJumpClockSec는 구간·방식·시각 점프를 정확히 처리한다", () => {
    expect(sessionPillFor(false, false, 15 * 3600 + 30 * 60, true)).toEqual({ kind: "ended", tone: "neutral", label: "끝" });
    expect(sessionPillFor(true, false, 9 * 3600)).toEqual({ kind: "gap", tone: "danger", label: "수집 끊김" });
    expect(sessionPillFor(false, true, 9 * 3600)).toEqual({ kind: "vi", tone: "warning", label: "단일가" });
    expect(sessionPillFor(false, false, 8 * 3600 + 30)).toEqual({ kind: "extended", tone: "neutral", label: "장전" });
    expect(sessionPillFor(false, false, 9 * 3600 + 30)).toEqual({ kind: "open", tone: "accent", label: "정규장" });
    expect(sessionPillFor(false, false, 16 * 3600)).toEqual({ kind: "extended", tone: "neutral", label: "장후" });

    expect(speedChipLabel({ kind: "time", speed: 0.5, skipIdleMs: null })).toBe("0.5x");
    expect(speedChipLabel({ kind: "time", speed: 5, skipIdleMs: null })).toBe("5x");
    expect(speedChipLabel({ kind: "tick", rateHz: 15, filter: "all" })).toBe("15틱/s");

    expect(hasActiveReplayOption(DEFAULT_PLAYBACK_PREFS)).toBe(false);
    expect(hasActiveReplayOption({ ...DEFAULT_PLAYBACK_PREFS, skipIdleMs: DEFAULT_SKIP_IDLE_MS })).toBe(true);
    expect(hasActiveReplayOption({ ...DEFAULT_PLAYBACK_PREFS, kind: "tick", tickFilter: "all" })).toBe(false);
    expect(hasActiveReplayOption({ ...DEFAULT_PLAYBACK_PREFS, kind: "tick", tickFilter: "trade" })).toBe(true);

    expect(parseJumpClockSec("09:15:30")).toBe(9 * 3600 + 15 * 60 + 30);
    expect(parseJumpClockSec("09:15")).toBe(9 * 3600 + 15 * 60);
    expect(parseJumpClockSec("091530")).toBe(9 * 3600 + 15 * 60 + 30);
    expect(parseJumpClockSec("25:00:00")).toBeNull();
    expect(parseJumpClockSec("abc")).toBeNull();
  });
});

describe("휴대폰 틱 복기 스크럽 바", () => {
  test("start 직후 empty·error로 전이해도 불러오는 중에 고정되지 않고 오류 문구를 보인다", () => {
    const edge = {
      kind: "before_earliest" as const,
      title: "이 날짜 이전 자료는 없습니다" as const,
      detail: "11/26부터 있습니다",
    };

    const bufferingEmpty: ActiveTickReplayState = {
      kind: "tick",
      runId: 1,
      target: { date: "20261124", start: { kind: "dayStart" }, autoPlay: false },
      load: { kind: "empty", edge, programEdge: edge },
      session: null,
      engine: null,
      isArchive: false,
      control: {
        playing: false,
        buffering: true,
        mode: { kind: "time", speed: 1, skipIdleMs: null },
        activeSecond: 9 * 3600,
        loadedSpanCount: 0,
      },
    };
    expect(tickScrubOverlayFor(bufferingEmpty, false)).toEqual({
      testId: "tick-replay-error",
      text: "이 날짜 이전 자료는 없습니다 · 11/26부터 있습니다",
    });
    expect(
      tickScrubOverlayFor({ ...bufferingEmpty, load: { kind: "error", message: REPLAY_REASON.failed } }, false),
    ).toEqual({
      testId: "tick-replay-error",
      text: REPLAY_REASON.failed,
      tone: "error",
    });

    const store = useReplayStore.getState();
    store.open(PHONE_SCOPE_KEY, "phone-chart" as never, "005930");
    const runId = store.startTick(PHONE_SCOPE_KEY, { date: "20261124", start: { kind: "dayStart" }, autoPlay: false });
    store.setLoad(PHONE_SCOPE_KEY, runId, { kind: "empty", edge, programEdge: edge });
    const tickStateOf = (): ActiveTickReplayState => {
      const phase = useReplayStore.getState().replays.get(PHONE_SCOPE_KEY)?.phase;
      if (phase === undefined || phase.kind !== "tick") throw new Error("틱 단계가 필요합니다");
      return phase;
    };
    const emptyActive = tickStateOf();

    function PhoneScrubberHarness({ active }: { readonly active: ActiveTickReplayState }) {
      const scrubber = useTickReplayScrubber({ mode: "tick", active, symbolName: "삼성전자" }, { withMs: false });
      return <PhoneTickReplayScrubber active={active} scrubber={scrubber} />;
    }

    const phoneView = render(<PhoneScrubberHarness active={emptyActive} />);
    expect(screen.queryByTestId("tick-replay-buffering")).toBeNull();
    expect(screen.getByTestId("tick-replay-error").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/26부터 있습니다");

    useReplayStore.getState().setLoad(PHONE_SCOPE_KEY, runId, { kind: "error", message: REPLAY_REASON.failed });
    phoneView.rerender(<PhoneScrubberHarness active={tickStateOf()} />);
    expect(screen.queryByTestId("tick-replay-buffering")).toBeNull();
    expect(screen.getByTestId("tick-replay-error").textContent).toBe(REPLAY_REASON.failed);
    phoneView.unmount();
  });
});
