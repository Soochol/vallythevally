import { beforeEach, expect, test } from "vitest";
import { DEFAULT_UI_PREFS } from "../persist/uiState";
import { activeThresholdWon } from "../layout/windows/tradeHighlight";
import { orderEntryKey, type OrderEntry } from "../layout/windows/orderEntries";
import { useUiStore } from "./ui";

beforeEach(() => useUiStore.getState().load(DEFAULT_UI_PREFS, {}));

test("관심종목 그룹을 접고 펴면서 없어진 그룹 id는 지운다", () => {
  const s = useUiStore.getState();
  s.setWatchGroupCollapsed("A", true, ["A", "B"]);
  s.setWatchGroupCollapsed("B", true, ["A", "B"]);
  expect(useUiStore.getState().prefs.collapsedWatchGroups).toEqual(["A", "B"]);
  const revision = useUiStore.getState().revision;
  s.setWatchGroupCollapsed("A", true, ["A", "B"]);
  expect(useUiStore.getState().revision).toBe(revision);
  s.setWatchGroupCollapsed("C", true, ["C", "B"]);
  expect(useUiStore.getState().prefs.collapsedWatchGroups).toEqual(["B", "C"]);
  s.setWatchGroupCollapsed("B", false, ["C", "B"]);
  expect(useUiStore.getState().prefs.collapsedWatchGroups).toEqual(["C"]);
  s.setWatchGroupCollapsed("Z", true, ["C"]);
  expect(useUiStore.getState().prefs.collapsedWatchGroups).toEqual(["C"]);
});

test("창 배치 방식을 바꾸면 한 번 저장하고 같은 값은 저장하지 않는다", () => {
  const revision = useUiStore.getState().revision;
  useUiStore.getState().setPlacementMode("dock");
  expect(useUiStore.getState().prefs.placementMode).toBe("dock");
  expect(useUiStore.getState().revision).toBe(revision + 1);
  useUiStore.getState().setPlacementMode("dock");
  expect(useUiStore.getState().revision).toBe(revision + 1);
});

test("호가주문창의 기억을 꺼내면 그 레이아웃의 그 창 기억만 지우고 없으면 저장하지 않는다", () => {
  const entry: OrderEntry = { quantity: 5, usedAt: 1 };
  const s = useUiStore.getState();
  for (const key of [orderEntryKey("L", "order-2", "A"), orderEntryKey("L", "order-2", "B"), orderEntryKey("L", "order-20", "A"), orderEntryKey("L", "order", "A"), orderEntryKey("M", "order-2", "A")]) s.rememberOrderEntry(key, entry);
  const revision = useUiStore.getState().revision;
  s.takeOrderWindow("L", "order-2");
  expect(Object.keys(useUiStore.getState().prefs.orderEntries).sort()).toEqual([orderEntryKey("L", "order", "A"), orderEntryKey("L", "order-20", "A"), orderEntryKey("M", "order-2", "A")].sort());
  expect(useUiStore.getState().revision).toBe(revision + 1);
  const prefs = useUiStore.getState().prefs;
  s.takeOrderWindow("L", "order-2");
  expect(useUiStore.getState().prefs).toBe(prefs);
  expect(useUiStore.getState().revision).toBe(revision + 1);
});

test("꺼낸 호가주문창의 기억은 되돌려 넣으면 그 창 기억을 그대로 되찾고 그 사이 남긴 기억은 대신한다", () => {
  const closed: OrderEntry = { quantity: 37, usedAt: 1 };
  const reused: OrderEntry = { quantity: 5, usedAt: 2 };
  const other: OrderEntry = { quantity: 9, usedAt: 3 };
  const s = useUiStore.getState();
  s.rememberOrderEntry(orderEntryKey("L", "order-2", "A"), closed);
  s.rememberOrderEntry(orderEntryKey("L", "order", "A"), other);
  const taken = s.takeOrderWindow("L", "order-2");
  expect(taken).toEqual({ [orderEntryKey("L", "order-2", "A")]: closed });
  s.rememberOrderEntry(orderEntryKey("L", "order-2", "B"), reused);
  s.restoreOrderWindow("L", "order-2", taken);
  expect(useUiStore.getState().prefs.orderEntries).toEqual({ [orderEntryKey("L", "order-2", "A")]: closed, [orderEntryKey("L", "order", "A")]: other });
  const prefs = useUiStore.getState().prefs;
  s.restoreOrderWindow("L", "order-3", {});
  expect(useUiStore.getState().prefs).toBe(prefs);
});

test("체결 하이라이트를 바꾸면 revision이 오르고 같은 값이면 저장하지 않으며 꺼지면 null을 돌려주고 마지막 직접 금액을 기억한다", () => {
  const before = useUiStore.getState().revision;
  expect(useUiStore.getState().lastCustomHighlightWon).toBeNull();

  const custom = { enabled: true, thresholdWon: 50_000_000, sound: true };
  useUiStore.getState().setTradeHighlight(custom);
  expect(useUiStore.getState().prefs.tradeHighlight).toEqual(custom);
  expect(useUiStore.getState().revision).toBe(before + 1);
  expect(activeThresholdWon(useUiStore.getState().prefs.tradeHighlight)).toBe(50_000_000);
  expect(useUiStore.getState().lastCustomHighlightWon).toBe(50_000_000);

  useUiStore.getState().setTradeHighlight({ enabled: true, thresholdWon: 50_000_000, sound: true });
  expect(useUiStore.getState().revision).toBe(before + 1);

  useUiStore.getState().setTradeHighlight({ enabled: true, thresholdWon: 10_000_000, sound: true });
  expect(useUiStore.getState().revision).toBe(before + 2);
  expect(useUiStore.getState().lastCustomHighlightWon).toBe(50_000_000);

  useUiStore.getState().setTradeHighlight({ enabled: false, thresholdWon: 10_000_000, sound: true });
  expect(useUiStore.getState().revision).toBe(before + 3);
  expect(activeThresholdWon(useUiStore.getState().prefs.tradeHighlight)).toBeNull();

  useUiStore.getState().setTradeHighlight({ enabled: true, thresholdWon: Number.POSITIVE_INFINITY, sound: false });
  useUiStore.getState().setTradeHighlight({ enabled: true, thresholdWon: 5_000_000, sound: false });
  expect(useUiStore.getState().prefs.tradeHighlight).toEqual({ enabled: false, thresholdWon: 10_000_000, sound: true });
  expect(useUiStore.getState().revision).toBe(before + 3);
});

test("체결 최소 금액 필터를 바꾸면 revision이 오르고 같은 값이면 prefs와 revision을 바꾸지 않으며 마지막 직접 금액을 기억한다", () => {
  const before = useUiStore.getState().revision;
  expect(useUiStore.getState().lastCustomMinWon).toBeNull();
  useUiStore.getState().setTradesMinWon(50_000_000);
  expect(useUiStore.getState().prefs.tradesMinWon).toBe(50_000_000);
  expect(useUiStore.getState().lastCustomMinWon).toBe(50_000_000);
  expect(useUiStore.getState().revision).toBe(before + 1);

  const prefs = useUiStore.getState().prefs;
  useUiStore.getState().setTradesMinWon(50_000_000);
  expect(useUiStore.getState().prefs).toBe(prefs);
  expect(useUiStore.getState().revision).toBe(before + 1);

  useUiStore.getState().setTradesMinWon(100_000_000);
  expect(useUiStore.getState().prefs.tradesMinWon).toBe(100_000_000);
  expect(useUiStore.getState().lastCustomMinWon).toBe(50_000_000);
  expect(useUiStore.getState().revision).toBe(before + 2);
});

test("주기 전환 날짜 유지를 바꾸면 revision이 오르고 같은 값이면 prefs와 revision을 바꾸지 않는다", () => {
  const before = useUiStore.getState().revision;
  useUiStore.getState().setKeepDateOnPeriodChange(true);
  expect(useUiStore.getState().prefs.keepDateOnPeriodChange).toBe(true);
  expect(useUiStore.getState().revision).toBe(before + 1);

  const prefs = useUiStore.getState().prefs;
  useUiStore.getState().setKeepDateOnPeriodChange(true);
  expect(useUiStore.getState().prefs).toBe(prefs);
  expect(useUiStore.getState().revision).toBe(before + 1);
});

test("전역 십자선 연동을 바꾸면 revision이 오르고 같은 값이면 prefs와 revision을 바꾸지 않는다", () => {
  const before = useUiStore.getState().revision;
  useUiStore.getState().setCrosshairSync({ enabled: true, scope: "symbol" });
  expect(useUiStore.getState().prefs.crosshairSync).toEqual({ enabled: true, scope: "symbol" });
  expect(useUiStore.getState().revision).toBe(before + 1);

  const prefs = useUiStore.getState().prefs;
  useUiStore.getState().setCrosshairSync({ enabled: true, scope: "symbol" });
  expect(useUiStore.getState().prefs).toBe(prefs);
  expect(useUiStore.getState().revision).toBe(before + 1);

  useUiStore.getState().setCrosshairSync({ enabled: false, scope: "symbol" });
  expect(useUiStore.getState().prefs.crosshairSync).toEqual({ enabled: false, scope: "symbol" });
  expect(useUiStore.getState().revision).toBe(before + 2);
});
