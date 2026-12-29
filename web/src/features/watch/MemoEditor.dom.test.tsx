// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { contrastRatioHex } from "../../lib/colorContrast";
import {
  computeMemoRowPaint,
  DEFAULT_MEMO_EFFECT,
  DEFAULT_MEMO_OPACITY,
  MEMO_LAST_STORAGE_KEY,
  MEMO_PALETTE,
  readLastMemoStyle,
  rgbToHex,
} from "../../lib/memoStyle";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { PhoneWatchMemoRow } from "../phone-watch/PhoneWatchMemoRow";
import { MemoEditor } from "./MemoEditor";
import { MemoRow } from "./MemoRow";
import { insertMemoAboveRow, insertMemoAtEnd } from "./watchlistEdits";
import "./memoIconCatalog";

const LIST_ID = "L-memo";

function seedList(groups: WatchGroup[]): Watchlist {
  const symbols = [...new Set(groups.flatMap((group) => group.symbols))];
  const list: Watchlist = { id: LIST_ID, name: "기본", symbols, groups };
  useWatchlistStore.getState().load([list], 1);
  return list;
}

function renderMemoHarness(groupId: string) {
  const root = createRef<HTMLDivElement>();
  const onClose = vi.fn();
  const onRemove = vi.fn();

  function Harness() {
    const group = useWatchlistStore((s) => s.lists[0]!.groups.find((g) => g.id === groupId)!);
    return (
      <div ref={root}>
        <div data-watch-group={group.id}>
          <MemoRow
            group={group}
            head="memo"
            editing
            onEdit={() => {}}
            onMenu={() => {}}
            onRemove={onRemove}
            onStep={() => {}}
          />
        </div>
        <MemoEditor listId={LIST_ID} group={group} root={root} onRemove={onRemove} onClose={onClose} />
      </div>
    );
  }

  return { ...renderWithProviders(<Harness />), onClose, onRemove };
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.dataset.theme = "dark";
  useSelectionStore.setState({ dialog: null, toast: null, toasts: [], putTarget: null });
});

afterEach(() => {
  localStorage.clear();
});

resetDomAfterEach();

test("배경색 4행×10색·없음·최근이 보이고 색을 고르면 hex 저장과 vv.recent-colors.v1 갱신이 함께 일어난다", () => {
  localStorage.setItem("vv.recent-colors.v1", JSON.stringify(["#215fc4"]));
  seedList([{ id: "g1", name: "반도체", symbols: ["005930"] }]);
  renderMemoHarness("g1");

  const colorGroup = screen.getByRole("group", { name: "배경색" });
  const swatches = colorGroup.querySelectorAll<HTMLButtonElement>("[data-memo-swatch]");
  expect(swatches).toHaveLength(40);
  expect(MEMO_PALETTE.map((r) => r.label).every((label) => colorGroup.textContent?.includes(label))).toBe(true);
  expect(within(colorGroup).getByRole("button", { name: "없음" })).toBeTruthy();

  const blueBtn = within(colorGroup).getByRole("button", { name: "기본 파랑" });
  fireEvent.click(blueBtn);

  const saved = useWatchlistStore.getState().lists[0]!.groups[0]!;
  expect(saved.color).toBe("#215FC4");
  expect(saved.opacity).toBe(DEFAULT_MEMO_OPACITY);
  expect(saved.effect).toBe(DEFAULT_MEMO_EFFECT);

  const recentStored = JSON.parse(localStorage.getItem("vv.recent-colors.v1") ?? "[]") as string[];
  expect(recentStored[0]).toBe("#215FC4");
  const recentBtn = colorGroup.querySelector<HTMLButtonElement>('[data-memo-recent="#215FC4"]');
  expect(recentBtn).not.toBeNull();
  expect(recentBtn!.getAttribute("aria-pressed")).toBe("true");
});

test("아이콘 피커는 묶음 탭, 32개 쪽 넘김(버튼·화살표 키), 한국어·영어 검색을 지원한다", async () => {
  seedList([{ id: "g1", name: "반도체", symbols: ["005930"] }]);
  renderMemoHarness("g1");

  const dialog = screen.getByRole("dialog", { name: "빈칸/메모 고치기" });
  const iconGroup = within(dialog).getByRole("group", { name: "아이콘" });
  await waitFor(() => expect(iconGroup.querySelectorAll("[data-memo-icon]").length).toBeGreaterThan(0));

  const tabs = within(iconGroup).getAllByRole("tab").map((tab) => tab.textContent);
  expect(tabs).toEqual(["최근", "표시", "시장·돈", "업종", "자연·지역", "모양"]);

  const sectorTab = within(iconGroup).getByRole("tab", { name: "업종" });
  fireEvent.click(sectorTab);
  expect(iconGroup.querySelectorAll(".watch-memo-icon-btn")).toHaveLength(32);
  expect(iconGroup.textContent).toContain("1 / 3 · 75개");

  fireEvent.keyDown(sectorTab, { key: "ArrowRight" });
  expect(iconGroup.textContent).toContain("1 / 3 · 75개");

  const page1First = iconGroup.querySelector("[data-memo-icon]")!.getAttribute("data-memo-icon");
  const nextBtn = within(iconGroup).getByRole("button", { name: "다음 쪽" });
  const prevBtn = within(iconGroup).getByRole("button", { name: "이전 쪽" });
  expect(prevBtn.hasAttribute("disabled")).toBe(true);

  fireEvent.click(nextBtn);
  expect(iconGroup.textContent).toContain("2 / 3 · 75개");
  expect(iconGroup.querySelectorAll(".watch-memo-icon-btn")).toHaveLength(32);
  expect(iconGroup.querySelector("[data-memo-icon]")!.getAttribute("data-memo-icon")).not.toBe(page1First);

  fireEvent.keyDown(nextBtn, { key: "ArrowRight" });
  expect(iconGroup.textContent).toContain("3 / 3 · 75개");
  expect(iconGroup.querySelectorAll(".watch-memo-icon-btn")).toHaveLength(12);

  fireEvent.keyDown(prevBtn, { key: "ArrowLeft" });
  expect(iconGroup.textContent).toContain("2 / 3 · 75개");

  const search = within(iconGroup).getByRole("textbox", { name: "아이콘 검색" });
  fireEvent.change(search, { target: { value: "반도체" } });
  expect(iconGroup.querySelector('[data-memo-icon="cpu"]')).not.toBeNull();

  fireEvent.change(search, { target: { value: "chip" } });
  expect(iconGroup.querySelector('[data-memo-icon="microchip"]')).not.toBeNull();

  fireEvent.click(iconGroup.querySelector<HTMLButtonElement>('[data-memo-icon="microchip"]')!);
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.icon).toBe("microchip");
});

test("아이콘에 색은 배경색이 없으면 비활성이고 배경색이 있으면 4.5:1 이상 대비로 아이콘만 칠한다", async () => {
  seedList([{ id: "g1", name: "반도체", icon: "cpu", symbols: ["005930"] }]);
  renderMemoHarness("g1");

  const rowEl = document.querySelector<HTMLElement>("[data-memo-row]")!;
  await waitFor(() => expect(rowEl.querySelector("svg")).not.toBeNull());
  const checkbox = screen.getByRole("checkbox", { name: "아이콘에 색" }) as HTMLInputElement;
  expect(checkbox.disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "기본 파랑" }));
  expect(checkbox.disabled).toBe(false);
  expect(rowEl.querySelector("svg")!.style.color).toBe("");

  fireEvent.click(checkbox);

  const saved = useWatchlistStore.getState().lists[0]!.groups[0]!;
  expect(saved.iconTint).toBe(true);
  const paint = computeMemoRowPaint({
    color: saved.color,
    opacity: saved.opacity,
    effect: saved.effect,
    iconTint: saved.iconTint,
    mode: "dark",
    hasContent: true,
  });
  expect(paint.iconColor).toBeDefined();
  expect(contrastRatioHex(paint.iconColor!, rgbToHex(paint.iconBgRgb))).toBeGreaterThanOrEqual(4.5);
  expect(rowEl.hasAttribute("data-memo-icon-tint")).toBe(true);
  expect(rowEl.querySelector("svg")!.style.color).not.toBe("");
});

test("vv.memo-last.v1은 배경색·농도·효과 세 가지만 기억하고 새 메모에만 적용하며 기존 메모와 글자·아이콘은 건드리지 않는다", async () => {
  seedList([
    { id: "existing", name: "기존 메모", icon: "star", color: "#00723A", opacity: 25, effect: "flat", symbols: ["005930"] },
    { id: "target", name: "편집 대상", symbols: ["000660"] },
  ]);
  const { unmount } = renderMemoHarness("target");

  const dialog = screen.getByRole("dialog", { name: "빈칸/메모 고치기" });
  await waitFor(() => expect(dialog.querySelectorAll("[data-memo-icon]").length).toBeGreaterThan(0));

  fireEvent.change(within(dialog).getByRole("textbox", { name: "메모 글자" }), { target: { value: "안 기억할 글자" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "기본 파랑" }));
  fireEvent.change(within(dialog).getByRole("slider", { name: "농도" }), { target: { value: "65" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "왼쪽 막대" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "별" }));

  const stored = JSON.parse(localStorage.getItem(MEMO_LAST_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
  expect(stored).toEqual({ color: "#215FC4", opacity: 65, effect: "edge" });
  expect(readLastMemoStyle()).toEqual({ color: "#215FC4", opacity: 65, effect: "edge" });

  unmount();

  act(() => {
    const current = useWatchlistStore.getState().lists[0]!;
    insertMemoAtEnd(current);
  });
  const appended = useWatchlistStore.getState().lists[0]!.groups.at(-1)!;
  expect(appended.name).toBe("");
  expect(appended.icon).toBeUndefined();
  expect(appended.color).toBe("#215FC4");
  expect(appended.opacity).toBe(65);
  expect(appended.effect).toBe("edge");

  act(() => {
    const current = useWatchlistStore.getState().lists[0]!;
    insertMemoAboveRow(current, { code: "000660", groupId: "target" });
  });
  const split = useWatchlistStore.getState().lists[0]!.groups.find((g) => g.symbols.includes("000660"))!;
  expect(split.name).toBe("");
  expect(split.icon).toBeUndefined();
  expect(split.color).toBe("#215FC4");
  expect(split.opacity).toBe(65);
  expect(split.effect).toBe("edge");

  const existing = useWatchlistStore.getState().lists[0]!.groups.find((g) => g.id === "existing")!;
  expect(existing).toEqual({ id: "existing", name: "기존 메모", icon: "star", color: "#00723A", opacity: 25, effect: "flat", symbols: ["005930"] });

  localStorage.removeItem(MEMO_LAST_STORAGE_KEY);
  let freshId = "";
  act(() => {
    const current = useWatchlistStore.getState().lists[0]!;
    freshId = insertMemoAtEnd(current)!;
  });
  const freshDefault = useWatchlistStore.getState().lists[0]!.groups.find((g) => g.id === freshId)!;
  expect(freshDefault.color).toBeUndefined();
  expect(freshDefault.opacity).toBeUndefined();
  expect(freshDefault.effect).toBeUndefined();

  renderMemoHarness(freshId);
  const freshDialog = screen.getByRole("dialog", { name: "빈칸/메모 고치기" });
  const freshColorGroup = within(freshDialog).getByRole("group", { name: "배경색" });
  expect(within(freshColorGroup).getByRole("button", { name: "없음" }).getAttribute("aria-pressed")).toBe("true");
  expect((within(freshDialog).getByRole("slider", { name: "농도" }) as HTMLInputElement).value).toBe("35");
  expect(within(freshDialog).getByRole("button", { name: "흐려짐" }).getAttribute("aria-pressed")).toBe("true");
});

test("휴대폰 PhoneWatchMemoRow도 색·농도·효과·아이콘 색·Lucide 아이콘을 똑같이 그린다", async () => {
  const group: WatchGroup = {
    id: "pm1",
    name: "조선·방산",
    icon: "ship",
    color: "#A44700",
    opacity: 55,
    effect: "chip",
    iconTint: true,
    symbols: ["005930"],
  };
  const { container } = renderWithProviders(
    <PhoneWatchMemoRow
      group={group}
      head="memo"
      editing={false}
      onEdit={() => {}}
      onMenu={() => {}}
      onRemove={() => {}}
      onStep={() => {}}
    />,
  );

  const rowEl = container.querySelector<HTMLElement>("[data-memo-row]")!;
  expect(rowEl.getAttribute("data-memo-color")).toBe("#A44700");
  expect(rowEl.getAttribute("data-memo-effect")).toBe("chip");
  expect(rowEl.getAttribute("data-memo-opacity")).toBe("55");
  expect(rowEl.hasAttribute("data-memo-icon-tint")).toBe(true);
  expect(rowEl.querySelector(".watch-memo-chip")).not.toBeNull();
  await waitFor(() => expect(rowEl.querySelector("svg")).not.toBeNull());
  expect(rowEl.querySelector("svg")!.style.color).not.toBe("");
});

test("연 메모를 다른 탭이 고치면 새 글자를 보이고, 색을 골라도 옛 글자로 덮지 않는다", () => {
  seedList([{ id: "g1", name: "옛 글자", symbols: ["005930"] }]);
  renderMemoHarness("g1");
  const name = () => useWatchlistStore.getState().lists[0]!.groups[0]!.name;
  const input = () => screen.getByRole<HTMLInputElement>("textbox", { name: "메모 글자" });
  fireEvent.change(input(), { target: { value: "내 글자 " } });
  expect(input().value).toBe("내 글자 ");
  act(() => {
    const list = useWatchlistStore.getState().lists[0]!;
    useWatchlistStore.getState().load([{ ...list, groups: [{ ...list.groups[0]!, name: "새 글자" }] }]);
  });
  expect(input().value).toBe("새 글자");
  fireEvent.click(screen.getByRole("button", { name: "기본 파랑" }));
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.color).toBeDefined();
  expect(name()).toBe("새 글자");
});
