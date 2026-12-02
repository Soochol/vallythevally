// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent } from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { windowId, type WindowId } from "../../layout/kinds";
import { touchWindow } from "../../stores/activeWindow";
import { DEFAULT_LAYOUT, chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { LIST_REPEAT_COMMIT_MS } from "../list/listKeys";
import { createRankingActiveRowStore, type RankingActiveRowStore, useRankingKeys } from "./rankingKeys";

const UNLISTED_NOTICE = "차트로 열 수 없는 종목입니다";

const makeRow = (rank: number, code: SymbolCode, name: string, listed = true): RankingRow => ({
  rank,
  code,
  name,
  listed,
  price: 70_000,
  changeRate: 1.5,
  figures: { kind: "tradeAmount", tradeAmount: 100_000_000_000, volume: 1_000_000, placesGained: 0 },
});

function RankingKeysHarness({
  enabled,
  sender,
  rows,
  activeRow,
  resetKey,
}: {
  enabled: boolean;
  sender: WindowId;
  rows: readonly RankingRow[];
  activeRow: RankingActiveRowStore;
  resetKey: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => activeRow.connect(), [activeRow]);
  useRankingKeys({
    enabled,
    sender,
    rows,
    scroller,
    activeRow,
    resetKey,
    unlistedNotice: UNLISTED_NOTICE,
  });
  return (
    <div ref={scroller}>
      <table>
        <tbody>
          {rows.map((row) => (
            <tr key={row.code} tabIndex={-1} data-code={row.code}>
              <td>{row.name}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function setupLinkedRanking() {
  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setLink(cell, "a");
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const ranking = useLayoutStore.getState().openWindow("ranking", undefined, { link: "a" })!;
  useSelectionStore.setState({ activeCell: cell, toast: null, toasts: [], dialog: null });
  return { cell, ranking };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  useSelectionStore.setState({ toast: null, toasts: [], dialog: null });
});

resetDomAfterEach();

test("반복 방향키 대기 중 enabled가 꺼지면 150ms 타이머가 취소되어 차트 전환과 미리보기 잔류가 일어나지 않는다", () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자"),
    makeRow(2, "000660", "SK하이닉스"),
    makeRow(3, "035420", "NAVER"),
  ];
  const activeRow = createRankingActiveRowStore(ranking);

  const view = renderWithProviders(
    <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />,
    { withToast: false },
  );
  touchWindow(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(activeRow.get()).toBe("000660");
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");

  view.rerender(
    <QueryClientProvider client={view.client}>
      <RankingKeysHarness enabled={false} sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />
    </QueryClientProvider>,
  );
  expect(activeRow.get()).toBe("005930");

  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });

  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(activeRow.get()).toBe("005930");
  expect(useSelectionStore.getState().toast).toBeNull();
  view.client.clear();
});

test("반복 방향키 대기 중 resetKey가 바뀌면 상장 밖 줄 예약 커밋과 알림이 모두 취소된다", () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자", true),
    makeRow(2, "900999", "상장 밖 종목", false),
    makeRow(3, "035420", "NAVER", true),
  ];
  const activeRow = createRankingActiveRowStore(ranking);

  const view = renderWithProviders(
    <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />,
    { withToast: false },
  );
  touchWindow(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(activeRow.get()).toBe("900999");
  expect(useSelectionStore.getState().toast).toBeNull();

  view.rerender(
    <QueryClientProvider client={view.client}>
      <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeVolume" />
    </QueryClientProvider>,
  );
  expect(activeRow.get()).toBe("005930");

  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });

  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(activeRow.get()).toBe("005930");
  expect(useSelectionStore.getState().toast).toBeNull();
  view.client.clear();
});
