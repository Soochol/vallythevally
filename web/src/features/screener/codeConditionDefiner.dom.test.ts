// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { Screens } from "../../api/generated/Screens";
import type { WindowId } from "../../layout/kinds";
import { useCodePanel } from "../../stores/codePanel";
import { useConditionLink, type ConditionLink } from "../../stores/conditionLink";
import { saveEntry, useCustomIndicators } from "../../stores/customIndicators";
import { flushDocuments, resetCustomIndicators } from "../../stores/customIndicatorLibrary";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { writeDraft } from "../custom-indicator/panelDrafts";
import { followCodeConditions } from "./codeCondition";
import { currentCustomContext } from "./customContext";
import { createScreenEditing } from "./screenEditing";

const definer = vi.hoisted(() => ({ release: () => {} }));
vi.mock("../../lib/customDefiner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/customDefiner")>()),
  loadCustomDefiner: () => new Promise((resolve) => {
    definer.release = () => resolve(() => null);
  }),
}));
vi.mock("../../api/customIndicators", () => ({
  fetchCustomIndicators: async () => [],
  saveCustomIndicator: async (doc: object) => ({ ...doc, updatedAt: 1 }),
  deleteCustomIndicator: async () => {},
}));

const WINDOW = "code-screener" as WindowId;
const pending: ConditionLink = { window: WINDOW, screen: "code-a", indicatorId: "code-mine", line: null, created: true };

let stop = () => {};

afterEach(() => {
  stop();
  useCodePanel.getState().close();
  resetCustomIndicators();
});

it("첫 지표의 정의를 읽기 전에 닫은 쓰다 만 코드도 읽고 나면 남긴다", async () => {
  const stored: Screens = { revision: 1, screens: [{ id: "code-a", name: "code-a", markets: [], exclude: [], conditions: [] }] };
  usePersistStore.setState({ phase: { kind: "ready" } as never });
  useLayoutStore.setState({ layout: { ...DEFAULT_LAYOUT, windows: [...DEFAULT_LAYOUT.windows, { id: WINDOW, link: null, kind: "screener", screen: "code-a" }] } as never });
  const hub = createScreenEditing({
    screens: { watch: (see) => see(stored), load: async () => ({ kind: "ok", list: stored }), put: async () => ({ kind: "ok", saved: stored }) },
    runner: { runs: () => ({}), check: async () => ({ kind: "ready" }), run: async () => {} },
    indicators: { current: currentCustomContext, subscribe: (listener) => useCustomIndicators.subscribe(listener) },
  });
  stop = followCodeConditions(() => hub);
  useCodePanel.getState().openCode({ kind: "new", chart: null, beside: WINDOW, indicatorId: pending.indicatorId }, pending);
  writeDraft(pending.indicatorId, { source: "signal = close >", over: "" });
  const saved = saveEntry({ id: pending.indicatorId, name: "새 지표", source: "", look: { place: null, plots: [] } });
  await vi.waitFor(() => expect(useCustomIndicators.getState().status).toBe("ready"));
  useCodePanel.getState().close();
  await Promise.resolve();
  expect(useCustomIndicators.getState().entries).toEqual([]);
  definer.release();
  await vi.waitFor(() => expect(useCustomIndicators.getState().entries).toHaveLength(1));
  expect(useConditionLink.getState().shelved).toEqual(pending);
  flushDocuments();
  await saved;
});
