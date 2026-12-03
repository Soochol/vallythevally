// @vitest-environment happy-dom
import { StrictMode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PatternBar } from "../../api/generated/PatternBar";
import type { PatternSimilarResponse } from "../../api/generated/PatternSimilarResponse";
import { ApiRequestError } from "../../api/http";
import * as api from "../../api/similarPatterns";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSimilarStore } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "./explain";
import { SimilarWindow } from "./SimilarWindow";

const sampleBar: PatternBar = {
  date: "2026-11-06",
  open: 59000,
  high: 60500,
  low: 58800,
  close: 60200,
  volume: 1500000,
  ma5: 59500,
  ma20: 58000,
  ma60: 55000,
  atr20: 1100,
  vma20: 1000000,
};

function sampleResponse(): PatternSimilarResponse {
  return {
    generation: 3,
    lastDay: "2026-11-06",
    reference: {
      code: "005930",
      name: "삼성전자",
      start: "2026-11-02",
      end: "2026-11-06",
      barCount: 3,
      frame: { alignment: "full_bullish", slope20: "up", slope60: "up", position: "above5" },
      features: [
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
        { body: 0.5, upperTail: 0.1, lowerTail: 0.1, gap: 0, volRatio: 0, ma5Dist: 0.2, ma20Dist: 0.5, dir: "up" },
      ],
      bars: [sampleBar, sampleBar, sampleBar],
      coreStartIndex: 0,
    },
    scanned: { total: 100, passedFrame: 10, aboveMinScore: 0 },
    matches: [],
    elapsedMs: 4,
    cached: false,
  };
}

describe("SimilarWindow lastRef auto-restore retry", () => {
  const simId = windowId("sim-restore");

  beforeEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    const base = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.setState({
      layout: {
        ...base,
        id: "lay-restore-test",
        windows: [
          ...base.windows,
          {
            id: simId,
            link: "a",
            kind: "similar",
            lastRef: { code: "005930", start: "2026-11-02", end: "2026-11-06" },
            filters: DEFAULT_SIMILAR_FILTERS,
          },
        ],
      },
    });
    useSimilarStore.setState({ windows: {}, selectModeByCell: {} });
  });

  afterEach(() => {
    cleanup();
  });

  it("retries lastRef auto-restore after an initial 409 conflict without self-cancelling", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    const searchSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockResolvedValueOnce(sampleResponse());

    render(<SimilarWindow id={simId} />);

    await waitFor(
      () => {
        expect(searchSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId("similar-ref-card")).toBeTruthy();
      },
      { timeout: 2000 },
    );
  });

  it("does not cancel a manual search started during the 409 backoff window", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    let resolveManual!: (v: PatternSimilarResponse) => void;
    const searchSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockImplementationOnce(() => new Promise((r) => { resolveManual = r; }));

    render(<SimilarWindow id={simId} />);
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));

    const manual = useSimilarStore.getState().searchByBars(simId, {
      code: "000660",
      start: "2026-11-02",
      end: "2026-11-06",
    });
    await new Promise((r) => setTimeout(r, 380));
    expect(searchSpy).toHaveBeenCalledTimes(2);
    resolveManual(sampleResponse());
    await manual;
    expect(useSimilarStore.getState().windows[simId]?.session).not.toBeNull();
  });

  it("recovers from an initial 409 conflict under StrictMode double-mount", async () => {
    vi.spyOn(api, "fetchSimilarPatterns").mockResolvedValue([]);
    const strictSpy = vi
      .spyOn(api, "searchSimilarPatterns")
      .mockRejectedValueOnce(new ApiRequestError("conflict", "취소됨"))
      .mockResolvedValueOnce(sampleResponse());

    render(
      <StrictMode>
        <SimilarWindow id={simId} />
      </StrictMode>,
    );
    await waitFor(
      () => {
        expect(strictSpy).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId("similar-ref-card")).toBeTruthy();
      },
      { timeout: 2000 },
    );
  });
});
