// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerFunnel } from "../../api/generated/ScreenerFunnel";
import { useScreenerRowsStore } from "../../stores/screenerRows";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { draftOf, type ScreenDraft } from "../screen-dialog/screenForm";
import { ConditionRows } from "./ConditionRows";

const SCREEN: Screen = {
  id: "s",
  name: "s",
  markets: [],
  exclude: [],
  conditions: [
    { kind: "new_high", period: "D", recentBars: 1, field: "high", n: 60 },
    { kind: "change", period: "D", recentBars: 1, back: 1, minPct: 3, maxPct: null },
  ],
};
const FUNNEL: ScreenerFunnel = { steps: [{ first: 0, last: 0, count: 300, without: 40, near: [] }, { first: 1, last: 1, count: 12, without: 300, near: [] }] };

let latest: ScreenDraft;

function Host({ past = false }: { past?: boolean }) {
  const [draft, setDraft] = useState(() => draftOf(SCREEN));
  latest = draft;
  const off = useScreenerRowsStore((s) => s.off);
  const offKeys = Object.values(off).flatMap((held) => (Array.isArray(held) ? held : held.keys));
  return <ConditionRows windowKey="w" screenId="s" draft={draft} offKeys={offKeys} funnel={FUNNEL} total={12} settling={false} past={past} locked={false} onChange={setDraft} />;
}

beforeEach(() => {
  stubFetch(() => ({ body: [] }));
  useScreenerRowsStore.setState({ off: {}, folded: {} });
});
resetDomAfterEach();

const rows = () => within(screen.getByRole("list", { name: "찾는 조건" })).getAllByRole("listitem");

test("숫자를 누르면 모두 골라지고 치는 대로 조건이 바뀌며 Esc는 되돌리고 Tab은 다음 숫자로 간다", async () => {
  renderWithProviders(<Host />);
  const first = screen.getByRole<HTMLInputElement>("textbox", { name: "1번 조건 신고가 기간" });
  act(() => first.focus());
  await waitFor(() => expect([first.selectionStart, first.selectionEnd]).toEqual([0, 2]));
  fireEvent.change(first, { target: { value: "120" } });
  expect(latest.conditions[0]).toMatchObject({ n: "120" });
  fireEvent.keyDown(first, { key: "Escape" });
  expect(latest.conditions[0]).toMatchObject({ n: "60" });
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "Tab" });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "2번 조건 최소 등락률" }));
});

test("줄마다 남는 종목 수와 설명이 있고 과거에는 건수로 적는다", () => {
  const { unmount } = renderWithProviders(<Host />);
  expect(rows().map((row) => row.querySelector(".cond-count")?.textContent)).toEqual(["300종목", "12종목"]);
  expect(screen.getAllByTitle("이 조건까지 검색된 종목 수")).toHaveLength(2);
  unmount();
  renderWithProviders(<Host past />);
  expect(screen.getAllByTitle("이 조건까지 검색된 건수")).toHaveLength(2);
});

test("빼면 남는 수를 보고 조건을 빼고, 접으면 숫자만 남는다", () => {
  renderWithProviders(<Host />);
  expect(screen.getByRole("button", { name: "고가가 60일 신고가 빼기" }).textContent).toBe("빼면 40");
  fireEvent.click(screen.getByRole("button", { name: "고가가 60일 신고가 빼기" }));
  expect(rows()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "접기" }));
  expect(rows().map((row) => row.textContent)).toEqual(["3%"]);
});

test("조건 추가를 누르면 조건 목록이 열린다", () => {
  renderWithProviders(<Host />);
  fireEvent.click(screen.getByRole("button", { name: "조건 더하기" }));
  expect(screen.getByRole("dialog", { name: "조건 추가" }).textContent).toContain("거래대금 순위");
});
