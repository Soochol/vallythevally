import { useEffect, useRef } from "react";
import { KINDS, specName } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { type ChartRightPanelDetail, useSelectionStore } from "../../stores/selection";
import { ChevronLeftIcon } from "../../ui/icons";
import { IndicatorEditorActions, IndicatorEditorBody, useIndicatorEditor } from "../indicator-dialog/IndicatorEditor";
import { MaLinesEditor } from "../indicator-dialog/MaLinesEditor";
import { addDefaultIndicator } from "./maActions";

export function IndicatorDetailPanel({ cellId, detail, onDismiss }: {
  cellId: WindowId;
  detail: ChartRightPanelDetail;
  onDismiss?(): void;
}) {
  const cell = useCell(cellId);
  const maSectionRef = useRef<HTMLElement>(null);
  const sameKind = cell.chartSettings.indicators.filter((item) => item.spec.kind === detail.kind);
  const active = sameKind.find((item) => item.id === detail.indicatorId) ?? sameKind[0] ?? null;

  useEffect(() => {
    if (!active) {
      const currentPanel = useSelectionStore.getState().chartRightPanels[cellId];
      if (currentPanel?.entry === "legend") useSelectionStore.getState().closeChartRightPanel(cellId);
      else useSelectionStore.getState().closeChartRightPanelDetail(cellId);
      return;
    }
    if (active.id !== detail.indicatorId) {
      useSelectionStore.getState().openChartRightPanelDetail(cellId, {
        kind: detail.kind,
        indicatorId: active.id,
        field: null,
      });
    }
  }, [cellId, detail.kind, detail.indicatorId, active?.id]);

  useEffect(() => {
    if (detail.kind !== "ma" || detail.field !== null) return;
    maSectionRef.current?.focus({ preventScroll: true });
  }, [detail]);

  if (!active) return null;

  const back = () => useSelectionStore.getState().closeChartRightPanelDetail(cellId, true);
  const dismiss = onDismiss ?? back;

  if (detail.kind === "ma") {
    return (
      <section ref={maSectionRef} tabIndex={-1} role="region" aria-label="이동평균 설정" data-indicator-detail="ma" className="crp-detail outline-none">
        <div className="crp-detail-head">
          <button type="button" className="crp-detail-back" aria-label="지표 목록으로" onClick={back}>
            <ChevronLeftIcon size={13} />
            <span>목록</span>
          </button>
          <h3 className="crp-detail-title">{`이동평균 · 선 ${sameKind.length}개`}</h3>
        </div>
        <div className="crp-detail-body">
          <MaLinesEditor cellId={cellId} focusDetail={detail} onEmpty={dismiss} />
        </div>
        <div className="ip-foot">
          <span>바로 반영 · Ctrl+Z로 되돌리기</span>
        </div>
      </section>
    );
  }

  return (
    <SingleIndicatorDetail
      key={`${cellId}:${active.id}`}
      cellId={cellId}
      indicatorId={active.id}
      detail={detail}
      sameKind={sameKind}
      onBack={back}
      onDismiss={dismiss}
    />
  );
}

function SingleIndicatorDetail({ cellId, indicatorId, detail, sameKind, onBack, onDismiss }: {
  cellId: WindowId;
  indicatorId: string;
  detail: ChartRightPanelDetail;
  sameKind: readonly IndicatorConfig[];
  onBack(): void;
  onDismiss(): void;
}) {
  const initial = useRef(
    chartWindows(useLayoutStore.getState().layout)
      .find((cell) => cell.id === cellId)
      ?.chartSettings.indicators.find((item) => item.id === indicatorId) ?? null,
  );
  if (!initial.current) return null;
  return (
    <SingleIndicatorDetailInner
      cellId={cellId}
      initial={initial.current}
      detail={detail}
      sameKind={sameKind}
      onBack={onBack}
      onDismiss={onDismiss}
    />
  );
}

function SingleIndicatorDetailInner({ cellId, initial, detail, sameKind, onBack, onDismiss }: {
  cellId: WindowId;
  initial: IndicatorConfig;
  detail: ChartRightPanelDetail;
  sameKind: readonly IndicatorConfig[];
  onBack(): void;
  onDismiss(): void;
}) {
  const editor = useIndicatorEditor(cellId, initial);
  const rootRef = useRef<HTMLElement>(null);
  const kindInfo = KINDS[detail.kind];
  const showChipBar = sameKind.length > 1 || kindInfo.fields.length > 0;

  useEffect(() => {
    if (detail.field === null) {
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    const input = rootRef.current?.querySelector<HTMLInputElement>(`input[data-field="${CSS.escape(detail.field)}"]`);
    if (!input || input.disabled) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [detail]);

  const selectInstance = (id: string) => {
    useSelectionStore.getState().openChartRightPanelDetail(cellId, {
      kind: detail.kind,
      indicatorId: id,
      field: null,
    });
  };

  const addAnother = () => {
    const createdId = addDefaultIndicator(cellId, detail.kind);
    if (createdId) selectInstance(createdId);
  };

  const handleRemoved = () => {
    const remaining = chartWindows(useLayoutStore.getState().layout)
      .find((cell) => cell.id === cellId)
      ?.chartSettings.indicators.filter((item) => item.spec.kind === detail.kind) ?? [];
    const next = remaining[0];
    if (next) selectInstance(next.id);
    else onDismiss();
  };

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-label={`${specName(initial.spec)} 설정`}
      data-indicator-detail={detail.kind}
      className="crp-detail outline-none"
      onKeyDown={editor.undoKeys}
    >
      <div className="crp-detail-head">
        <button type="button" className="crp-detail-back" aria-label="지표 목록으로" onClick={onBack}>
          <ChevronLeftIcon size={13} />
          <span>목록</span>
        </button>
        <h3 className="crp-detail-title">{kindInfo.label}</h3>
        <IndicatorEditorActions cellId={cellId} live={editor.live} onRemoved={handleRemoved} />
      </div>
      {showChipBar && (
        <div className="crp-detail-chips" role="group" aria-label={`${kindInfo.label} 고르기`}>
          {sameKind.length > 1 && sameKind.map((item) => {
            const suffix = specName(item.spec).replace(kindInfo.label, "").trim() || kindInfo.label;
            return (
              <button
                key={item.id}
                type="button"
                className="ui-chip"
                data-size="xs"
                aria-pressed={item.id === initial.id}
                onClick={() => selectInstance(item.id)}
              >
                {suffix}
              </button>
            );
          })}
          {kindInfo.fields.length > 0 && (
            <button type="button" className="ia-more" title="같은 지표를 하나 더 넣습니다" onClick={addAnother}>
              ＋ 하나 더
            </button>
          )}
        </div>
      )}
      <div className="crp-detail-body">
        <IndicatorEditorBody cellId={cellId} editor={editor} onClose={onDismiss} />
      </div>
      <div className="ip-foot">
        <span>바로 반영 · Ctrl+Z로 되돌리기</span>
        <button type="button" className="ip-reset" disabled={!editor.modified} onClick={editor.backToStart}>
          처음 값으로
        </button>
      </div>
    </section>
  );
}
