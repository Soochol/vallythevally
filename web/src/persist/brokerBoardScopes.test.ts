import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../chart/settings";
import { windowId } from "../layout/kinds";
import type { EditableLayout } from "../stores/layout";
import { brokerBoardScopesKey, clearBrokerBoardScopes, hydrateBrokerBoardScopes, readBrokerBoardScopes, writeBrokerBoardScopes } from "./brokerBoardScopes";

function installMemoryStorage() {
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
    clear: () => { memory.clear(); },
  });
  return memory;
}

function sampleLayout(id: string, windows: EditableLayout["windows"]): EditableLayout {
  return {
    id,
    name: id,
    sync: { crosshair: true, scroll: true, crosshairScope: "all" },
    windows: [
      { id: windowId("cell-0"), link: null, kind: "chart", symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
      ...windows,
    ],
    placement: { v: 1, dock: null, canvas: null },
  };
}

let memory: Map<string, string>;

beforeEach(() => {
  memory = installMemoryStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("창별 boardScope all만 저장하고 top으로 되돌리면 키를 지운다", () => {
  const withAll = sampleLayout("L1", [
    { id: windowId("brokers"), link: null, kind: "brokers", boardScope: "all" },
    { id: windowId("brokers-2"), link: null, kind: "brokers" },
  ]);
  writeBrokerBoardScopes(withAll);
  expect(memory.has(brokerBoardScopesKey("L1"))).toBe(true);

  const serverStripped = sampleLayout("L1", [
    { id: windowId("brokers"), link: null, kind: "brokers" },
    { id: windowId("brokers-2"), link: null, kind: "brokers" },
  ]);
  const hydrated = hydrateBrokerBoardScopes(serverStripped);
  expect(hydrated.windows.find((w) => w.id === "brokers")).toMatchObject({ kind: "brokers", boardScope: "all" });
  expect(hydrated.windows.find((w) => w.id === "brokers-2")).not.toHaveProperty("boardScope");

  writeBrokerBoardScopes(serverStripped);
  expect(memory.has(brokerBoardScopesKey("L1"))).toBe(false);
});

test("손상되었거나 알 수 없는 값은 무시하고 clearBrokerBoardScopes는 해당 레이아웃만 지운다", () => {
  memory.set(brokerBoardScopesKey("L1"), JSON.stringify({ v: 1, scopes: { brokers: "all", gone: "all", bad: "top5" } }));
  memory.set(brokerBoardScopesKey("L2"), JSON.stringify({ v: 1, scopes: { brokers: "all" } }));

  const layout = sampleLayout("L1", [{ id: windowId("brokers"), link: null, kind: "brokers" }]);
  expect([...readBrokerBoardScopes(layout)]).toEqual([["brokers", "all"]]);

  clearBrokerBoardScopes("L1");
  expect(memory.has(brokerBoardScopesKey("L1"))).toBe(false);
  expect(memory.has(brokerBoardScopesKey("L2"))).toBe(true);
});
