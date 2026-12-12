import { useEffect, useRef } from "react";
import { KINDS, specName } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { useSheetDrag } from "../../ui/useSheetDrag";
import { CloseIcon } from "../../ui/icons";
import { cellSelector, CHART_POP_TRIGGERS } from "../indicator-command/open";
import { Popover } from "../../ui/Popover";
import { IndicatorEditorActions, IndicatorEditorBody, useIndicatorEditor } from "./IndicatorEditor";

const NO_ANCHOR_RECT = () => undefined;

export function IndicatorPopover({ cellId, indicatorId, anchor, field, onSelect, onClose }: {
  cellId: WindowId;
  indicatorId: string;
  anchor: HTMLElement;
  field: string | null;
  onSelect(indicatorId: string): void;
  onClose(): void;
}) {
  const trigger = useRef(anchor);
  trigger.current = anchor;
  const activeId = useRef(indicatorId);
  activeId.current = indicatorId;

  const isOwnToggle = (target: Node) => target instanceof Element
    && target.closest("[data-indicator-command=toggle]")?.closest("[data-indicator-row]")?.getAttribute("data-indicator-row") === activeId.current
    && target.closest(cellSelector(cellId)) !== null;

  return (
    <Popover
      isInside={(target) => target instanceof Element && target.closest(CHART_POP_TRIGGERS) !== null}
      releasesClick={isOwnToggle}
      anchor={trigger}
      anchorRect={NO_ANCHOR_RECT}
      solid
      onClose={onClose}
      data-chart-control=""
      className="ip-popover ip-sheet-host"
    >
      <IndicatorSheetLoader
        key={`${cellId}:${indicatorId}`}
        cellId={cellId}
        indicatorId={indicatorId}
        field={field}
        onSelect={onSelect}
        onClose={onClose}
      />
    </Popover>
  );
}

function IndicatorSheetLoader({ cellId, indicatorId, field, onSelect, onClose }: {
  cellId: WindowId;
  indicatorId: string;
  field: string | null;
  onSelect(indicatorId: string): void;
  onClose(): void;
}) {
  const initial = useRef(
    chartWindows(useLayoutStore.getState().layout)
      .find((cell) => cell.id === cellId)
      ?.chartSettings.indicators.find((item) => item.id === indicatorId) ?? null,
  );
  if (!initial.current) return null;
  return (
    <IndicatorSheetContent
      cellId={cellId}
      initial={initial.current}
      field={field}
      onSelect={onSelect}
      onClose={onClose}
    />
  );
}

function IndicatorSheetContent({ cellId, initial, field, onSelect, onClose }: {
  cellId: WindowId;
  initial: IndicatorConfig;
  field: string | null;
  onSelect(indicatorId: string): void;
  onClose(): void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const editor = useIndicatorEditor(cellId, initial);
  const indicators = useCell(cellId).chartSettings.indicators;
  const onPointerDown = useSheetDrag(sheet, true, onClose);

  useEffect(() => {
    if (field === null) return;
    const input = sheet.current?.querySelector<HTMLInputElement>(`input[data-field="${CSS.escape(field)}"]`);
    if (!input || input.disabled) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [field]);

  return (
    <div
      ref={sheet}
      role="dialog"
      aria-label={`${specName(initial.spec)} 설정`}
      data-chart-control=""
      className="ip-sheet"
      onPointerDown={onPointerDown}
      onKeyDown={editor.undoKeys}
    >
      <div data-sheet-handle="" aria-hidden="true" className="ui-sheet-handle">
        <span />
      </div>
      <div className="ip-head" data-sheet-header="">
        <h3 className="flex-1 truncate text-m font-semibold">{KINDS[initial.spec.kind].label}</h3>
        <IndicatorEditorActions cellId={cellId} live={editor.live} onRemoved={onClose} />
        <button type="button" className="icon-btn phone:h-11 phone:w-11" aria-label="설정 닫기" title="닫기 (Esc)" onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      </div>
      {indicators.length > 1 && (
        <div className="ip-switch" role="group" aria-label="이 칸의 지표">
          {indicators.map((item) => (
            <button
              key={item.id}
              type="button"
              className="ui-chip ip-switch-chip"
              data-size="xs"
              aria-current={item.id === initial.id ? "true" : undefined}
              onClick={() => onSelect(item.id)}
            >
              {specName(item.spec)}
            </button>
          ))}
        </div>
      )}
      <div className="ip-body">
        <IndicatorEditorBody cellId={cellId} editor={editor} onClose={onClose} />
      </div>
      <div className="ip-foot">
        <span>바로 반영 · Ctrl+Z로 되돌리기</span>
        <button type="button" className="ip-reset" disabled={!editor.modified} onClick={editor.backToStart}>
          처음 값으로
        </button>
      </div>
    </div>
  );
}
