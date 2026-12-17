import { useCallback, useRef, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { direction, formatPercent } from "../../lib/format";
import { quoteBook } from "../../stores/realtime";
import { DIRECTION_TEXT, stripSignPrefix } from "../list/listRow";
import { setCollapsed } from "../watch/groupActions";
import { MemoRow } from "../watch/MemoRow";
import type { MemoHead } from "../watch/watchVirtual";
import { type GroupSummary, summarizeGroup } from "./model";
import { useLongPress } from "./useLongPress";

export interface PhoneWatchMemoRowProps {
  readonly group: WatchGroup;
  readonly head: Exclude<MemoHead, "none">;
  readonly collapsed: boolean;
  readonly editing: boolean;
  readonly panelId: string;
  readonly onEdit: () => void;
  readonly onMenu: (x: number, y: number, trigger: HTMLElement) => void;
  readonly onRemove: () => void;
  readonly onStep: (step: -1 | 1) => void;
}

function useGroupSummary(codes: readonly SymbolCode[]): GroupSummary {
  const cachedRef = useRef<GroupSummary>({ count: codes.length, avgChangeRate: null, direction: "flat" });
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubs = codes.map((code) => quoteBook.subscribe(code, listener));
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [codes],
  );

  const getSnapshot = useCallback((): GroupSummary => {
    const next = summarizeGroup(codes, (code) => quoteBook.get(code).quote);
    const prev = cachedRef.current;
    if (prev.count === next.count && prev.avgChangeRate === next.avgChangeRate && prev.direction === next.direction) {
      return prev;
    }
    cachedRef.current = next;
    return next;
  }, [codes]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function formatGroupAvgRate(avgRate: number): string {
  const dir = direction(avgRate);
  const magnitude = stripSignPrefix(formatPercent(avgRate));
  if (dir === "up") return `▲ ${magnitude}`;
  if (dir === "down") return `▼ ${magnitude}`;
  return magnitude;
}

function AverageRate({ codes }: { readonly codes: readonly SymbolCode[] }) {
  const summary = useGroupSummary(codes);
  if (summary.avgChangeRate === null) return null;
  return (
    <span aria-hidden="true" className={`phone-watch-memo-rate num ${DIRECTION_TEXT[summary.direction]}`}>
      {formatGroupAvgRate(summary.avgChangeRate)}
    </span>
  );
}

export function PhoneWatchMemoRow({ group, head, collapsed, editing, panelId, onEdit, onMenu, onRemove, onStep }: PhoneWatchMemoRowProps) {
  const press = useLongPress((x, y, pressed) => onMenu(x, y, pressed.querySelector<HTMLElement>("[data-memo]") ?? pressed));
  return (
    <div className="phone-watch-memo" {...press}>
      <MemoRow
        group={group}
        head={head}
        collapsed={collapsed}
        editing={editing}
        panelId={panelId}
        trailing={head === "memo" ? <AverageRate codes={group.symbols} /> : undefined}
        onEdit={onEdit}
        onFold={(next) => setCollapsed(group.id, next)}
        onMenu={onMenu}
        onRemove={onRemove}
        onStep={onStep}
      />
    </div>
  );
}
