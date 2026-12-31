import { type KeyboardEvent, useState } from "react";
import { KINDS, placementsOf } from "../../chart/indicators/kinds";
import { resolvePanelScales, type ResolvedAxisSlot } from "../../chart/indicators/scales";
import { type IndicatorConfig, MAX_INDICATORS_PER_PANEL, placementOfConfig, sameIndicatorStyle, sameJsonValue } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { Row } from "../../ui/DialogParts";
import { ChevronRightIcon, DRAWING_ICONS, EyeIcon, Icon } from "../../ui/icons";
import { isUndoKey, undoChartSettings } from "../../chart/settingsHistory";
import { removeIndicatorWithUndo } from "../indicator-inspector/removalUndo";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { endSettingPeek, peekSetting } from "../../stores/settingsPeek";
import { draftStyle, nextColor, startDraft, type Draft } from "./indicatorForm";
import { IndicatorSettingsForm } from "./IndicatorSettingsForm";
import { useLiveIndicatorDraft } from "./liveDraft";

const AXIS_OPTIONS = [
  { value: "right", label: "오른쪽" },
  { value: "left", label: "왼쪽" },
  { value: "overlay", label: "따로" },
] as const satisfies readonly SegmentedOption<ResolvedAxisSlot>[];

const sameSetup = (a: IndicatorConfig, b: IndicatorConfig): boolean =>
  sameJsonValue(a.spec, b.spec)
  && sameIndicatorStyle(a.spec.kind, a.style, b.style)
  && placementOfConfig(a) === placementOfConfig(b);

export function useIndicatorEditor(cellId: WindowId, initial: IndicatorConfig) {
  const { draft, setDraft, validator, check, color, revert } = useLiveIndicatorDraft(cellId, initial);
  const live = useLayoutStore((s) => chartWindows(s.layout).find((cell) => cell.id === cellId)?.chartSettings.indicators.find((i) => i.id === initial.id)) ?? initial;
  const startBase = useLayoutStore((s) => nextColor(chartWindows(s.layout).find((cell) => cell.id === cellId)?.chartSettings.indicators.filter((i) => i.id !== initial.id) ?? []));
  const candle = useLayoutStore((s) => chartWindows(s.layout).find((cell) => cell.id === cellId)?.chartSettings.candleColors);
  const [placed, setPlaced] = useState(false);
  const modified = placed || !sameSetup(live, initial);

  const change = (next: Draft) => {
    if (next.placement !== draft.placement) setPlaced(true);
    setDraft(next);
  };

  const peek = (next: Draft | null) => {
    if (next === null) return endSettingPeek();
    const style = draftStyle(next, next.colors);
    peekSetting("chart", (saved) => ({ ...saved, indicators: saved.indicators.map((item) => (item.id === initial.id ? { ...item, style } : item)) }), cellId);
  };

  const backToStart = () => {
    revert();
    setPlaced(false);
    setDraft(startDraft(initial, initial.spec.kind));
  };

  const syncFromStore = () => {
    const current = chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId)?.chartSettings.indicators.find((i) => i.id === initial.id);
    if (current) setDraft(startDraft(current, current.spec.kind));
  };

  const undoKeys = (event: KeyboardEvent) => {
    const command = isUndoKey(event.nativeEvent);
    if (!command || isTypingTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!undoChartSettings({ kind: "open" }, command === "redo")) return;
    syncFromStore();
  };

  return { draft, startBase, candle, change, peek, check, color, validator, live, modified, backToStart, undoKeys, syncFromStore };
}

export type IndicatorEditorState = ReturnType<typeof useIndicatorEditor>;

export function IndicatorEditorBody({ cellId, editor, onClose, rearrange = false }: {
  cellId: WindowId;
  editor: IndicatorEditorState;
  onClose(): void;
  rearrange?: boolean;
}) {
  const { draft, change, peek, check, live } = editor;
  return (
    <>
      <div role="group" aria-label="설정값" className="flex flex-col gap-3">
        <IndicatorSettingsForm draft={draft} errors={check.errors} onChange={change} onPeek={peek} startBase={editor.startBase} candle={editor.candle} />
        <EditorErrors editor={editor} />
      </div>
      {live.panel !== "price" && <PanelPlace cellId={cellId} config={live} onClose={onClose} rearrange={rearrange} />}
    </>
  );
}

export function EditorErrors({ editor: { draft, check, validator } }: { editor: IndicatorEditorState }) {
  return (
    <>
      {check.errors.filter((error) => !KINDS[draft.form.kind].fields.some((f) => f.key === error.field)).map((error, i) => <p key={i} className="text-s text-danger">{error.message}</p>)}
      {validator === "failed" && <p role="alert" className="text-s text-danger">지표 설정 검사기를 불러오지 못했습니다. 새로고침해 보세요.</p>}
    </>
  );
}

export function IndicatorEditorActions({ cellId, live, onRemoved, iconSize = 15, removable = true }: {
  cellId: WindowId;
  live: IndicatorConfig;
  onRemoved(): void;
  iconSize?: number;
  removable?: boolean;
}) {
  const shown = live.visible;
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label={shown ? "지표 숨기기" : "지표 보이기"}
        aria-pressed={!shown}
        title={shown ? "숨기기" : "보이기"}
        onClick={() => useLayoutStore.getState().updateIndicator(cellId, live.id, { visible: !shown })}
      >
        <EyeIcon size={iconSize} off={!shown} />
      </button>
      {removable && <button
        type="button"
        className="icon-btn text-danger"
        aria-label="지표 지우기"
        title="지우기"
        onClick={() => { removeIndicatorWithUndo(cellId, live); onRemoved(); }}
      >
        <Icon path={DRAWING_ICONS.trash} size={iconSize} />
      </button>}
    </>
  );
}

export function PanelPlace({ cellId, config, onClose, rearrange }: { cellId: WindowId; config: IndicatorConfig; onClose(): void; rearrange: boolean }) {
  const [open, setOpen] = useState(false);
  const settings = useCell(cellId).chartSettings;
  const panelIndex = settings.panels.findIndex((panel) => panel.id === config.panel);
  const members = settings.indicators.filter((item) => item.panel === config.panel);
  const slot = members.length > 1 ? resolvePanelScales(settings.indicators, config.panel).get(config.id)?.slot ?? "right" : null;
  const store = useLayoutStore.getState();
  const above = settings.panels[panelIndex - 1]?.id ?? "price";
  const mergeable = panelIndex >= 0 && (above === "price"
    ? placementsOf(config.spec.kind).includes("price")
    : settings.indicators.filter((item) => item.panel === above).length < MAX_INDICATORS_PER_PANEL);

  return <section className="ip-place @container">
    <button type="button" className="ip-place-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ChevronRightIcon size={11} />
      <span>자세히 · 패널</span>
    </button>
    {open && <div className="ip-place-body">
      {slot !== null && <Row label="Y축">
        <Segmented label="Y축" mode="pressed" variant="plain" options={AXIS_OPTIONS} value={slot} onChange={(axis) => store.setIndicatorAxis(cellId, config.id, axis)} />
      </Row>}
      <Row label="패널">
        <span role="group" aria-label="패널 순서와 접기" className="ip-chips">
          <button type="button" className="ui-chip ip-chip" disabled={panelIndex <= 0} onClick={() => store.movePanel(cellId, config.panel, -1)}>위로</button>
          <button type="button" className="ui-chip ip-chip" disabled={panelIndex < 0 || panelIndex >= settings.panels.length - 1} onClick={() => store.movePanel(cellId, config.panel, 1)}>아래로</button>
          <button type="button" className="ui-chip ip-chip" onClick={() => { store.togglePanel(cellId, config.panel); onClose(); }}>접기</button>
        </span>
      </Row>
      {rearrange && <Row label="패널 구성">
        <span role="group" aria-label="패널 합치기와 나누기" className="ip-chips">
          <button type="button" className="ui-chip ip-chip" disabled={!mergeable} onClick={() => store.mergeIndicatorIntoPanel(cellId, config.id, above)}>위 패널과 합치기</button>
          <button type="button" className="ui-chip ip-chip" disabled={members.length <= 1} onClick={() => store.splitIndicatorToNewPanel(cellId, config.id, panelIndex + 1)}>새 패널로 나누기</button>
        </span>
      </Row>}
      <p className="text-xs text-text-3">{rearrange ? "범례 줄을 끌어다 놓아도 패널을 합치고 나눌 수 있습니다." : "범례 줄을 끌어다 놓으면 패널을 합치고 나눌 수 있습니다."}</p>
    </div>}
  </section>;
}
