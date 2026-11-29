import { type KeyboardEvent, useState } from "react";
import { KINDS } from "../../chart/indicators/kinds";
import { resolvePanelScales, type ResolvedAxisSlot } from "../../chart/indicators/scales";
import { type IndicatorConfig, MAX_INDICATORS_PER_PANEL, placementOfConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { Row } from "../dialog/DialogParts";
import { ChevronRightIcon, DRAWING_ICONS, EyeIcon, Icon } from "../icons";
import { isUndoKey, undoChartSettings } from "../indicator-command/settingsHistory";
import { removeIndicatorWithUndo } from "../indicator-inspector/removalUndo";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { startDraft, type Draft } from "./indicatorForm";
import { IndicatorSettingsForm } from "./IndicatorSettingsForm";
import { useLiveIndicatorDraft } from "./liveDraft";

const AXIS_OPTIONS = [
  { value: "right", label: "오른쪽" },
  { value: "left", label: "왼쪽" },
  { value: "overlay", label: "따로" },
] as const satisfies readonly SegmentedOption<ResolvedAxisSlot>[];

const sameSetup = (a: IndicatorConfig, b: IndicatorConfig): boolean =>
  JSON.stringify(a.spec) === JSON.stringify(b.spec)
  && JSON.stringify(a.style) === JSON.stringify(b.style)
  && placementOfConfig(a) === placementOfConfig(b);

export function useIndicatorEditor(cellId: WindowId, initial: IndicatorConfig) {
  const { draft, setDraft, validator, check, color, revert } = useLiveIndicatorDraft(cellId, initial);
  const live = useLayoutStore((s) => chartWindows(s.layout).find((cell) => cell.id === cellId)?.chartSettings.indicators.find((i) => i.id === initial.id)) ?? initial;
  const [placed, setPlaced] = useState(false);
  const modified = placed || !sameSetup(live, initial);

  const change = (next: Draft) => {
    if (next.placement !== draft.placement) setPlaced(true);
    setDraft(next);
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

  return { draft, change, check, color, validator, live, modified, backToStart, undoKeys, syncFromStore };
}

export type IndicatorEditorState = ReturnType<typeof useIndicatorEditor>;

export function IndicatorEditorBody({ cellId, editor, onClose }: {
  cellId: WindowId;
  editor: IndicatorEditorState;
  onClose(): void;
}) {
  const { draft, change, check, color, validator, live } = editor;
  return (
    <>
      <div role="group" aria-label="설정값" className="flex flex-col gap-3">
        <IndicatorSettingsForm draft={draft} color={color} errors={check.errors} onChange={change} foldColors />
        {check.errors.filter((error) => !KINDS[draft.form.kind].fields.some((f) => f.key === error.field)).map((error, i) => <p key={i} className="text-s text-danger">{error.message}</p>)}
        {validator === "failed" && <p role="alert" className="text-s text-danger">지표 설정 검사기를 불러오지 못했습니다. 새로고침해 보세요.</p>}
      </div>
      {live.panel !== "price" && <PanelPlace cellId={cellId} config={live} onClose={onClose} />}
    </>
  );
}

export function IndicatorEditorActions({ cellId, live, onRemoved, iconSize = 15 }: {
  cellId: WindowId;
  live: IndicatorConfig;
  onRemoved(): void;
  iconSize?: number;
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
      <button
        type="button"
        className="icon-btn text-danger"
        aria-label="지표 지우기"
        title="지우기"
        onClick={() => { removeIndicatorWithUndo(cellId, live); onRemoved(); }}
      >
        <Icon path={DRAWING_ICONS.trash} size={iconSize} />
      </button>
    </>
  );
}

function PanelPlace({ cellId, config, onClose }: { cellId: WindowId; config: IndicatorConfig; onClose(): void }) {
  const [open, setOpen] = useState(false);
  const settings = useCell(cellId).chartSettings;
  const panelIndex = settings.panels.findIndex((panel) => panel.id === config.panel);
  const members = settings.indicators.filter((item) => item.panel === config.panel);
  const others = settings.panels
    .filter((panel) => panel.id !== config.panel)
    .map((panel) => ({ panel, members: settings.indicators.filter((item) => item.panel === panel.id) }))
    .filter((entry) => entry.members.length > 0);
  const slot = members.length > 1 ? resolvePanelScales(settings.indicators, config.panel).get(config.id)?.slot ?? "right" : null;
  const store = useLayoutStore.getState();

  return <section className="ip-place @container">
    <button type="button" className="ip-place-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ChevronRightIcon size={11} />
      <span>자세히 · 패널 자리</span>
    </button>
    {open && <div className="ip-place-body">
      <Row label="자리">
        <span role="group" aria-label="패널 자리" className="ip-chips">
          <button type="button" className="ui-chip ip-chip" aria-pressed={members.length === 1} onClick={() => { if (members.length > 1) store.splitIndicatorToNewPanel(cellId, config.id, panelIndex + 1); }}>따로</button>
          {others.map(({ panel, members: group }) => {
            const names = group.map((item) => KINDS[item.spec.kind].label).join("·");
            return <button key={panel.id} type="button" className="ui-chip ip-chip" aria-pressed={false} disabled={group.length >= MAX_INDICATORS_PER_PANEL} title={group.length >= MAX_INDICATORS_PER_PANEL ? `한 패널에는 ${MAX_INDICATORS_PER_PANEL}개까지입니다` : undefined} onClick={() => store.mergeIndicatorIntoPanel(cellId, config.id, panel.id)}>{names} 패널에 합치기</button>;
          })}
          {members.length > 1 && <span className="ip-chip-note">{members.filter((item) => item.id !== config.id).map((item) => KINDS[item.spec.kind].label).join("·")}와 같은 패널</span>}
        </span>
      </Row>
      {slot !== null && <Row label="Y축">
        <Segmented label="Y축" mode="pressed" variant="boxed" options={AXIS_OPTIONS} value={slot} onChange={(axis) => store.setIndicatorAxis(cellId, config.id, axis)} />
      </Row>}
      <Row label="패널">
        <span role="group" aria-label="패널 순서와 접기" className="ip-chips">
          <button type="button" className="ui-chip ip-chip" disabled={panelIndex <= 0} onClick={() => store.movePanel(cellId, config.panel, -1)}>위로</button>
          <button type="button" className="ui-chip ip-chip" disabled={panelIndex < 0 || panelIndex >= settings.panels.length - 1} onClick={() => store.movePanel(cellId, config.panel, 1)}>아래로</button>
          <button type="button" className="ui-chip ip-chip" onClick={() => { store.togglePanel(cellId, config.panel); onClose(); }}>접기</button>
        </span>
      </Row>
      <p className="text-xs text-text-3">범례 줄을 끌어다 놓아도 패널을 합치고 나눌 수 있습니다.</p>
    </div>}
  </section>;
}
