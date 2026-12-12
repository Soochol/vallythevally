import { isBrokerBoardScope, type BrokerBoardScope } from "../layout/windows/brokerPrefs";
import type { EditableLayout } from "../stores/layout";

type StoredBrokerBoardScopes = { v: 1; scopes: Record<string, BrokerBoardScope> };

export const brokerBoardScopesKey = (layoutId: string) => `vv.broker-board-scopes.${layoutId}`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readBrokerBoardScopes(layout: EditableLayout): ReadonlyMap<string, BrokerBoardScope> {
  const scopes = new Map<string, BrokerBoardScope>();
  try {
    const raw = globalThis.localStorage?.getItem(brokerBoardScopesKey(layout.id));
    if (!raw) return scopes;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.v !== 1 || !isRecord(parsed.scopes)) return scopes;
    const brokerIds = new Set(layout.windows.filter((w) => w.kind === "brokers").map((w) => w.id));
    for (const id of brokerIds) {
      if (!Object.prototype.hasOwnProperty.call(parsed.scopes, id)) continue;
      const value = parsed.scopes[id];
      if (isBrokerBoardScope(value) && value !== "top") scopes.set(id, value);
    }
  } catch {
    return new Map();
  }
  return scopes;
}

export function hydrateBrokerBoardScopes(layout: EditableLayout): EditableLayout {
  const saved = readBrokerBoardScopes(layout);
  if (saved.size === 0) return layout;
  let changed = false;
  const windows = layout.windows.map((w) => {
    if (w.kind !== "brokers" || w.boardScope !== undefined) return w;
    const scope = saved.get(w.id);
    if (scope === undefined) return w;
    changed = true;
    return { ...w, boardScope: scope };
  });
  return changed ? { ...layout, windows } : layout;
}

export function writeBrokerBoardScopes(layout: EditableLayout): void {
  try {
    const key = brokerBoardScopesKey(layout.id);
    const scopes: Record<string, BrokerBoardScope> = {};
    let count = 0;
    for (const w of layout.windows) {
      if (w.kind !== "brokers" || w.boardScope === undefined || w.boardScope === "top") continue;
      scopes[w.id] = w.boardScope;
      count += 1;
    }
    if (count === 0) {
      globalThis.localStorage?.removeItem(key);
      return;
    }
    const stored: StoredBrokerBoardScopes = { v: 1, scopes };
    globalThis.localStorage?.setItem(key, JSON.stringify(stored));
  } catch {
    return;
  }
}

export function clearBrokerBoardScopes(layoutId: string): void {
  try {
    globalThis.localStorage?.removeItem(brokerBoardScopesKey(layoutId));
  } catch {
    return;
  }
}
