import { useEffect, useRef } from "react";
import { KINDS, specName } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { CloseIcon } from "../icons";
import { cellSelector, CHART_POP_TRIGGERS } from "../indicator-command/open";
import { Popover } from "../overlay/Popover";
import { IndicatorEditorActions, IndicatorEditorBody, useIndicatorEditor } from "./IndicatorEditor";

const MIN_ROOM_BELOW = 240;

export function IndicatorPopover({ cellId, initial, anchor, field, onClose }: {
  cellId: WindowId;
  initial: IndicatorConfig;
  anchor: HTMLElement;
  field: string | null;
  onClose(): void;
}) {
  const trigger = useRef(anchor);
  const sheet = useRef<HTMLDivElement>(null);
  const editor = useIndicatorEditor(cellId, initial);

  useEffect(() => {
    if (field === null) return;
    const input = sheet.current?.querySelector<HTMLInputElement>(`input[data-field="${CSS.escape(field)}"]`);
    if (!input || input.disabled) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [field]);

  const isOwnToggle = (target: Node) => target instanceof Element
    && target.closest("[data-indicator-command=toggle]")?.closest("[data-indicator-row]")?.getAttribute("data-indicator-row") === initial.id
    && target.closest(cellSelector(cellId)) !== null;

  return <Popover isInside={(target) => target instanceof Element && target.closest(CHART_POP_TRIGGERS) !== null} releasesClick={isOwnToggle} anchor={trigger} solid follow fitBelow={MIN_ROOM_BELOW} onClose={onClose} role="dialog" aria-label={`${specName(initial.spec)} 설정`} data-chart-control="" className="ip-popover" onKeyDown={editor.undoKeys}>
    <div ref={sheet} className="ip-sheet">
      <div className="ip-head">
        <h3 className="flex-1 text-m font-semibold">{KINDS[initial.spec.kind].label}</h3>
        <IndicatorEditorActions cellId={cellId} live={editor.live} onRemoved={onClose} />
        <button type="button" className="icon-btn" aria-label="설정 닫기" title="닫기 (Esc)" onClick={onClose}><CloseIcon size={14} /></button>
      </div>
      <div className="ip-body">
        <IndicatorEditorBody cellId={cellId} editor={editor} onClose={onClose} />
      </div>
      <div className="ip-foot">
        <span>바로 반영 · Ctrl+Z로 되돌리기</span>
        <button type="button" className="ip-reset" disabled={!editor.modified} onClick={editor.backToStart}>처음 값으로</button>
      </div>
    </div>
  </Popover>;
}
