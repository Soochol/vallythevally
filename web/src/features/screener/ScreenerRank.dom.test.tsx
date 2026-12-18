// @vitest-environment happy-dom
import { useState } from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_SORT, nextSort } from "../../lib/screener";
import { windowId } from "../../layout/kinds";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { addCondition, changeKind, checkCondition, draftOf, type ConditionDraft } from "../screen-dialog/screenForm";
import { PhoneResultTable } from "./PhoneResultTable";
import { ScreenerColumnPicker } from "./ScreenerColumnPicker";
import { SentenceCondition } from "./SentenceFields";

const RANK: Condition = { kind: "rank", by: "traded_value", within: 50 };
const SCREEN: Screen = { id: "s", name: "순위", markets: [], exclude: [], conditions: [RANK, { kind: "rank", by: "gain", within: 10 }] };
const ROWS: ScreenerRow[] = [
  { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: 2.5, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false, ranks: { traded_value: 2, gain: 8 } },
  { symbol: "000660", name: "SK하이닉스", close: 180_000, changeRate: -1.5, matchedDate: "2026-11-11", latestBarDate: "2026-11-11", provisional: false, ranks: { traded_value: 1, gain: 3 } },
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => (String(input).startsWith("/api/quotes") ? Response.json([]) : Response.json({}))));
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
  useScreenerStore.setState({ extraColumns: [], hiddenAutoColumns: [], showBars: true });
});

resetDomAfterEach();

function RankLine({ onLine }: { onLine?: (line: ConditionDraft) => void }) {
  const [line, setLine] = useState<ConditionDraft>(() => changeKind(addCondition(draftOf(null)), 0, "volume_rank").conditions[0]!);
  onLine?.(line);
  return <SentenceCondition ids="t" line={line} index={0} onChange={setLine} onKind={() => {}} />;
}

test("순위 숫자를 누르면 10·20·30·50·100·200을 고를 수 있고 고른 값이 줄에 들어간다", () => {
  let latest: ConditionDraft | null = null;
  renderWithProviders(<RankLine onLine={(line) => { latest = line; }} />);
  fireEvent.click(screen.getByRole("button", { name: "조건 1 순위" }));
  const presets = screen.getByRole("dialog", { name: "조건 1 순위 자주 쓰는 값" });
  expect(within(presets).getAllByRole("button").map((button) => button.textContent)).toEqual(["10", "20", "30", "50", "100", "200"]);
  fireEvent.click(within(presets).getByRole("button", { name: "100" }));
  expect(screen.getByRole("button", { name: "조건 1 순위" }).textContent).toBe("100");
  const check = checkCondition(latest!);
  expect(check).toEqual({ ok: true, condition: { kind: "rank", by: "volume", within: 100 } });
});

test("순위에 빈 값, 0, 음수, 소수를 넣으면 줄 아래에 순위 오류가 보인다", () => {
  renderWithProviders(<RankLine />);
  for (const typed of ["", "0", "-3", "2.5"]) {
    fireEvent.click(screen.getByRole("button", { name: "조건 1 순위" }));
    const input = screen.getByRole("textbox", { name: "조건 1 순위" });
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("alert").textContent, typed).toBe("순위: 1 이상의 정수를 넣으세요");
    expect(screen.getByRole("button", { name: "조건 1 순위" }).getAttribute("aria-invalid")).toBe("true");
  }
  fireEvent.click(screen.getByRole("button", { name: "조건 1 순위" }));
  const input = screen.getByRole("textbox", { name: "조건 1 순위" });
  fireEvent.change(input, { target: { value: "30" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("열 설정은 순위 조건이 있을 때만 그 순위 열을 조건 열로 올리고 끄고 켤 수 있다", () => {
  const { unmount } = renderWithProviders(<ScreenerColumnPicker conditions={SCREEN.conditions} />);
  fireEvent.click(screen.getByRole("button", { name: "스크리너 열 설정" }));
  const list = screen.getByRole("list", { name: "스크리너 추가 열" });
  expect(within(list).getAllByRole("listitem").map((item) => [item.textContent, within(item).getByRole("switch").getAttribute("aria-checked")])).toEqual([
    ["거래대금 순위조건", "true"],
    ["상승률 순위조건", "true"],
    ["거래대금", "false"],
    ["프로그램", "false"],
    ["고래", "false"],
    ["VI", "false"],
    ["매칭일", "false"],
  ]);
  fireEvent.click(within(list).getByRole("switch", { name: /^상승률 순위/ }));
  expect(useScreenerStore.getState().hiddenAutoColumns).toEqual(["rankGain"]);
  expect(within(list).getByRole("switch", { name: /^상승률 순위/ }).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(within(list).getByRole("switch", { name: /^상승률 순위/ }));
  expect(useScreenerStore.getState().hiddenAutoColumns).toEqual([]);
  unmount();

  renderWithProviders(<ScreenerColumnPicker conditions={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "스크리너 열 설정" }));
  const plain = screen.getByRole("list", { name: "스크리너 추가 열" });
  expect(within(plain).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["거래대금", "프로그램", "고래", "VI", "매칭일"]);
});

test("휴대폰 결과 표도 순위 열을 '2위' 꼴로 보이고 머리를 눌러 순위 오름차순으로 정렬을 요청한다", () => {
  const onSort = vi.fn();
  renderWithProviders(<PhoneResultTable screen={SCREEN} asOf="2026-11-12" rows={ROWS} selected={null} sort={nextSort(DEFAULT_SORT, "rankTradedValue")} onSort={onSort} onSelect={vi.fn()} />);
  const first = document.querySelector('tr[data-row="005930"]')!;
  expect(first.textContent).toContain("2위");
  expect(first.textContent).toContain("8위");
  fireEvent.click(screen.getByRole("button", { name: /거래대금 순위/ }));
  expect(onSort).toHaveBeenCalledWith({ key: "rankTradedValue", descending: true });
  fireEvent.click(screen.getByRole("button", { name: /상승률 순위/ }));
  expect(onSort).toHaveBeenLastCalledWith({ key: "rankGain", descending: false });
});
