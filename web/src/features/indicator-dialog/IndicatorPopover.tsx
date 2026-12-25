import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef } from "react";
import { isCustom } from "../../chart/indicators/custom";
import { KINDS, specName } from "../../chart/indicators/kinds";
import { CodeButton } from "../indicator-command/CodeButton";
import { codeTargetOf } from "../indicator-command/codeTarget";
import { CustomSettings } from "../indicator-command/CustomSettings";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { useSheetDrag } from "../../ui/useSheetDrag";
import { cellSelector, CHART_POP_TRIGGERS } from "../indicator-command/open";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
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
  const Content = isCustom(initial.current.spec) ? CustomSheetContent : IndicatorSheetContent;
  return (
    <Content
      cellId={cellId}
      initial={initial.current}
      field={field}
      onSelect={onSelect}
      onClose={onClose}
    />
  );
}

interface SheetContentProps {
  cellId: WindowId;
  initial: IndicatorConfig;
  field: string | null;
  onSelect(indicatorId: string): void;
  onClose(): void;
}

function SheetFrame({ sheet, title, onClose, children, onKeyDown }: {
  sheet: RefObject<HTMLDivElement | null>;
  title: string;
  onClose(): void;
  children: ReactNode;
  onKeyDown?(event: KeyboardEvent): void;
}) {
  const onPointerDown = useSheetDrag(sheet, true, onClose);
  return (
    <div ref={sheet} role="dialog" aria-label={`${title} 설정`} data-chart-control="" className="ip-sheet" onPointerDown={onPointerDown} onKeyDown={onKeyDown}>
      <div data-sheet-handle="" aria-hidden="true" className="ui-sheet-handle">
        <span />
      </div>
      {children}
    </div>
  );
}

function IndicatorSwitch({ indicators, currentId, onSelect }: { indicators: readonly IndicatorConfig[]; currentId: string; onSelect(indicatorId: string): void }) {
  if (indicators.length <= 1) return null;
  return (
    <div className="ip-switch" role="group" aria-label="이 칸의 지표">
      {indicators.map((item) => (
        <button
          key={item.id}
          type="button"
          className="ui-chip ip-switch-chip"
          data-size="xs"
          aria-current={item.id === currentId ? "true" : undefined}
          onClick={() => onSelect(item.id)}
        >
          {specName(item.spec)}
        </button>
      ))}
    </div>
  );
}

function CustomSheetContent({ cellId, initial, field, onSelect, onClose }: SheetContentProps) {
  const sheet = useRef<HTMLDivElement>(null);
  const indicators = useCell(cellId).chartSettings.indicators;
  const live = indicators.find((item) => item.id === initial.id) ?? initial;

  return (
    <SheetFrame sheet={sheet} title={specName(initial.spec)} onClose={onClose}>
      <PopoverFrame
        className="ip-frame"
        head={{
          title: specName(initial.spec),
          aside: <IndicatorEditorActions cellId={cellId} live={live} onRemoved={onClose} />,
          onClose,
          closeLabel: "설정 닫기",
        }}
        footer={(
          <>
            <span>바로 반영 · Ctrl+Z로 되돌리기</span>
            <CodeButton target={codeTargetOf(cellId, live)} />
          </>
        )}
      >
        <IndicatorSwitch indicators={indicators} currentId={initial.id} onSelect={onSelect} />
        <CustomSettings cellId={cellId} configId={initial.id} field={field} />
      </PopoverFrame>
    </SheetFrame>
  );
}

function IndicatorSheetContent({ cellId, initial, field, onSelect, onClose }: SheetContentProps) {
  const sheet = useRef<HTMLDivElement>(null);
  const editor = useIndicatorEditor(cellId, initial);
  const indicators = useCell(cellId).chartSettings.indicators;

  useEffect(() => {
    if (field === null) return;
    const input = sheet.current?.querySelector<HTMLInputElement>(`input[data-field="${CSS.escape(field)}"]`);
    if (!input || input.disabled) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [field]);

  return (
    <SheetFrame sheet={sheet} title={specName(initial.spec)} onClose={onClose} onKeyDown={editor.undoKeys}>
      <PopoverFrame
        className="ip-frame"
        head={{
          title: KINDS[initial.spec.kind].label,
          aside: <IndicatorEditorActions cellId={cellId} live={editor.live} onRemoved={onClose} />,
          onClose,
          closeLabel: "설정 닫기",
        }}
        footer={(
          <>
            <span>바로 반영 · Ctrl+Z로 되돌리기</span>
            <button type="button" className="ip-reset" disabled={!editor.modified} onClick={editor.backToStart}>
              처음 값으로
            </button>
            <CodeButton target={codeTargetOf(cellId, editor.live)} />
          </>
        )}
      >
        <IndicatorSwitch indicators={indicators} currentId={initial.id} onSelect={onSelect} />
        <IndicatorEditorBody cellId={cellId} editor={editor} onClose={onClose} />
      </PopoverFrame>
    </SheetFrame>
  );
}
