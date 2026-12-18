import { chartWindows, useLayoutStore, useWindowName, type WindowState } from "../../stores/layout";
import { CloseIcon, CollapseIcon, DockIcon, ExpandIcon, PinIcon } from "../../ui/icons";
import { IntegratedBadge } from "../market-window/parts";
import { ScreenerUpdatingMark } from "../screener/ScreenerPanel";
import { ChartHeadTools } from "./ChartHeadTools";
import { IndexIntradayHeadTools } from "../index-intraday/IndexIntradayHeadTools";
import { LinkDot } from "./LinkDot";
import { closeWindow, LAST_CHART_REASON } from "./manage";
import { WindowHeadSlotHost } from "./windowHeadSlot";
import { WindowSubject } from "./WindowSubject";

type HeaderProps = { window: WindowState } & (
  | { action: { kind: "attach"; run(): void }; maximized?: never; onMaximize?: never; alwaysOnTop?: never; onToggleAlwaysOnTop?: never }
  | { action?: never; maximized: boolean; onMaximize(): void; alwaysOnTop: boolean; onToggleAlwaysOnTop(): void }
);

export function WindowHeader({ window, maximized, onMaximize, alwaysOnTop, onToggleAlwaysOnTop, action }: HeaderProps) {
  const alone = useLayoutStore((s) => window.kind === "chart" && chartWindows(s.layout).length <= 1);
  const name = useWindowName(window);
  const showChartControls = window.kind === "chart";
  return (
    <>
      <span className="window-name">
        <span className="window-title">{name}</span>
        <WindowSubject window={window} />
      </span>
      <LinkDot window={window} selected />
      {window.kind === "screener" && <ScreenerUpdatingMark />}
      <IntegratedBadge id={window.id} kind={window.kind} />
      <WindowHeadSlotHost windowId={window.id} slot="badges" />
      <span className="window-actions">{showChartControls && <ChartHeadTools cellId={window.id} variant="window" />}{window.kind === "index_intraday" && <IndexIntradayHeadTools windowId={window.id} variant="window" />}
        <WindowHeadSlotHost windowId={window.id} slot="tools" />
        <span className="window-frame-ctl">{action ? (
          <button type="button" className="window-action" aria-label={`${name} 붙이기`} title="붙이기" onClick={action.run}><DockIcon size={14} /></button>
        ) : (
          <>
            <button type="button" className="window-action" data-skip-canvas-activate="" aria-label={`${name} ${alwaysOnTop ? "항상 위 해제" : "항상 위"}`} title={alwaysOnTop ? "항상 위 해제" : "항상 위"} aria-pressed={alwaysOnTop} onClick={onToggleAlwaysOnTop}><PinIcon size={14} filled={alwaysOnTop} /></button>
            <button type="button" className="window-action" aria-label={`${name} ${maximized ? "원래 크기로" : "크게 보기"}`} title={maximized ? "원래 크기로" : "크게 보기"} aria-pressed={maximized} onClick={onMaximize}>{maximized ? <CollapseIcon size={14} /> : <ExpandIcon size={14} />}</button>
          </>
        )}
        <button type="button" className="window-action" aria-label={`${name} 닫기`} title={alone ? LAST_CHART_REASON : undefined} disabled={alone} onClick={() => closeWindow(window.id, name)}><CloseIcon size={14} /></button></span>
      </span>
    </>
  );
}
