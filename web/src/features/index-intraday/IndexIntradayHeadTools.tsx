import { lazy, Suspense, useEffect, useRef } from "react";
import type { IndexIntradayView } from "../../api/generated/IndexIntradayView";
import type { IndexRange } from "../../api/generated/IndexRange";
import type { WindowId } from "../../layout/kinds";
import { DEFAULT_INDEX_RANGE } from "../../layout/windows/indexSeries";
import { useLayoutStore } from "../../stores/layout";
import { useIndexSettingsOpen, useIndexSettingsPanel } from "../../stores/indexSettingsPanel";
import { CogIcon } from "../../ui/icons";
import { useLinkedStock } from "./linkedStock";
import "./indexHead.css";

const IndexIntradaySettingsPopover = lazy(() => import("./IndexIntradaySettingsPopover").then((module) => ({ default: module.IndexIntradaySettingsPopover })));

const RANGE_NAMES: Readonly<Record<IndexRange, string>> = { today: "오늘", fiveDays: "5일" };
const RANGES: readonly IndexRange[] = ["today", "fiveDays"];

function PlotChoices({ windowId }: { windowId: WindowId }) {
  const view = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === windowId);
    return win?.kind === "index_intraday" ? win.view : undefined;
  });
  const setWindowIndexIntraday = useLayoutStore((s) => s.setWindowIndexIntraday);
  const stock = useLinkedStock(windowId);
  const range = view?.range ?? DEFAULT_INDEX_RANGE;
  const patch = (change: Partial<IndexIntradayView>) => setWindowIndexIntraday(windowId, { view: { ...view, ...change } });
  return (
    <span className="idx-choices" onPointerDown={(event) => event.stopPropagation()}>
      <button
        type="button"
        aria-pressed={view?.stock === true}
        disabled={stock === null}
        title={stock === null ? "연동된 차트에 종목이 없습니다" : "연동된 차트의 종목 함께 보기"}
        onClick={() => patch({ stock: view?.stock !== true })}
      >
        종목
      </button>
      <span className="idx-range" role="group" aria-label="기간">
        {RANGES.map((option) => (
          <button key={option} type="button" aria-pressed={range === option} onClick={() => patch({ range: option })}>
            {RANGE_NAMES[option]}
          </button>
        ))}
      </span>
    </span>
  );
}

export function IndexIntradayHeadTools({ windowId, variant }: { windowId: WindowId; variant: "dock" | "window" }) {
  const button = useRef<HTMLButtonElement>(null);
  const open = useIndexSettingsOpen(windowId);
  useEffect(() => () => useIndexSettingsPanel.getState().close(windowId), [windowId]);
  return (
    <>
      <PlotChoices windowId={windowId} />
      <button
        ref={button}
        type="button"
        className={variant === "dock" ? "dock-chart-settings" : "window-action window-chart-settings"}
        data-testid="index-intraday-settings-button"
        aria-label="지수 당일 설정"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="지수 당일 설정"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => useIndexSettingsPanel.getState().toggle(windowId)}
      >
        <CogIcon size={14} />
      </button>
      {open && (
        <Suspense fallback={null}>
          <IndexIntradaySettingsPopover windowId={windowId} anchor={button} />
        </Suspense>
      )}
    </>
  );
}
