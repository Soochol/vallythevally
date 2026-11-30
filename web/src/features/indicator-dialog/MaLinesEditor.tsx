import { type KeyboardEvent, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { MaMethod } from "../../api/generated/MaMethod";
import { indicatorCssColor, shownColor } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import { readChartBackgroundHex } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import type { ChartRightPanelDetail } from "../../stores/selection";
import { Errors } from "../dialog/DialogParts";
import { addDefaultIndicator, toggleMaPeriod } from "../indicator-command/maActions";
import { QUICK_MA_PERIODS } from "../indicator-command/model";
import { isUndoKey, undoChartSettings } from "../indicator-command/settingsHistory";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { IndicatorEditorActions, useIndicatorEditor } from "./IndicatorEditor";
import { IndicatorSettingsForm } from "./IndicatorSettingsForm";

const MA_METHODS = [
  { value: "sma", label: "단순" },
  { value: "ema", label: "지수" },
] as const satisfies readonly SegmentedOption<MaMethod>[];

export function MaLinesEditor({ cellId, focusDetail, onEmpty }: {
  cellId: WindowId;
  focusDetail?: ChartRightPanelDetail;
  onEmpty?(): void;
}) {
  const cell = useCell(cellId);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = themeKey ? readChartBackgroundHex() : "";
  const maLines = cell.chartSettings.indicators.filter((item) => item.spec.kind === "ma");
  const [styleOpenId, setStyleOpenId] = useState<string | null>(null);
  const [syncNonce, setSyncNonce] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusDetail) return;
    if (focusDetail.field !== null) {
      const selector = `[data-ma-line="${CSS.escape(focusDetail.indicatorId)}"] input[data-field="${CSS.escape(focusDetail.field)}"]`;
      const input = rootRef.current?.querySelector<HTMLInputElement>(selector);
      if (!input || input.disabled) return;
      input.focus({ preventScroll: true });
      input.select();
      return;
    }
    const row = rootRef.current?.querySelector<HTMLElement>(`[data-ma-line="${CSS.escape(focusDetail.indicatorId)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [focusDetail]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const command = isUndoKey(event.nativeEvent);
    if (!command || isTypingTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (undoChartSettings({ kind: "open" }, command === "redo")) {
      setSyncNonce((n) => n + 1);
    }
  };

  const handleRemoved = () => {
    const remaining = chartWindows(useLayoutStore.getState().layout)
      .find((item) => item.id === cellId)
      ?.chartSettings.indicators.some((item) => item.spec.kind === "ma") ?? false;
    if (!remaining) onEmpty?.();
  };

  return (
    <div ref={rootRef} className="ma-ed" onKeyDown={onKeyDown}>
      <span role="group" aria-label="이동평균 기간" className="ia-ma-chips">
        {QUICK_MA_PERIODS.map((period) => {
          const line = maLines.find((item) => item.spec.kind === "ma" && item.spec.period === period);
          return (
            <button
              key={period}
              type="button"
              className="ui-chip ia-ma-chip"
              data-size="xs"
              aria-pressed={line !== undefined}
              aria-label={`이동평균 ${period}`}
              style={line ? { background: indicatorCssColor(shownColor(line.spec, line.style.colors), chartBg) } : undefined}
              onClick={() => toggleMaPeriod(cellId, period)}
            >
              {period}
            </button>
          );
        })}
      </span>
      {maLines.map((line) => (
        <MaLineRow
          key={`${cellId}:${line.id}`}
          cellId={cellId}
          line={line}
          chartBg={chartBg}
          active={maLines.length > 1 && focusDetail?.indicatorId === line.id}
          styleOpen={styleOpenId === line.id}
          syncNonce={syncNonce}
          onToggleStyle={() => setStyleOpenId((prev) => (prev === line.id ? null : line.id))}
          onRemoved={handleRemoved}
        />
      ))}
      <button type="button" className="ia-more ma-add" onClick={() => addDefaultIndicator(cellId, "ma")}>
        ＋ 선 추가
      </button>
      <p className="crp-detail-note">색 칸을 누르면 그 선의 굵기와 색이 펼쳐집니다. 값은 바로 반영됩니다.</p>
    </div>
  );
}

function MaLineRow({ cellId, line, chartBg, active, styleOpen, syncNonce, onToggleStyle, onRemoved }: {
  cellId: WindowId;
  line: IndicatorConfig;
  chartBg: string;
  active: boolean;
  styleOpen: boolean;
  syncNonce: number;
  onToggleStyle(): void;
  onRemoved(): void;
}) {
  const initial = useRef(line);
  const editor = useIndicatorEditor(cellId, initial.current);
  const errorId = useId();

  useEffect(() => {
    if (syncNonce > 0) editor.syncFromStore();
  }, [syncNonce]);

  const periodErrors = editor.check.errors.filter((error) => error.field === "period").map((error) => error.message);
  const livePeriod = editor.live.spec.kind === "ma" ? editor.live.spec.period : "";
  const methodValue = (editor.draft.form.text.method === "ema" ? "ema" : "sma") satisfies MaMethod;

  return (
    <div className="ma-line" data-ma-line={line.id} data-active={active ? "true" : undefined} data-hidden={!editor.live.visible ? "true" : undefined}>
      <div className="ma-line-top">
        <button
          type="button"
          className="ma-dot"
          aria-label={`이동평균 ${livePeriod} 색·굵기`}
          aria-expanded={styleOpen}
          style={{ background: indicatorCssColor(editor.color, chartBg) }}
          onClick={onToggleStyle}
        />
        <input
          data-field="period"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label="기간"
          value={editor.draft.form.text.period ?? ""}
          aria-invalid={periodErrors.length > 0}
          aria-describedby={periodErrors.length > 0 ? errorId : undefined}
          className="ui-field ma-period-input"
          onChange={(event) => editor.change({
            ...editor.draft,
            form: { ...editor.draft.form, text: { ...editor.draft.form.text, period: event.target.value } },
          })}
        />
        <Segmented
          label="계산 방식"
          mode="pressed"
          size="xs"
          variant="boxed"
          options={MA_METHODS}
          value={methodValue}
          onChange={(method) => editor.change({
            ...editor.draft,
            form: { ...editor.draft.form, text: { ...editor.draft.form.text, method } },
          })}
        />
        <IndicatorEditorActions cellId={cellId} live={editor.live} onRemoved={onRemoved} iconSize={14} />
      </div>
      <Errors id={errorId} messages={periodErrors} />
      {styleOpen && (
        <div className="ma-line-style">
          <IndicatorSettingsForm
            draft={editor.draft}
            errors={editor.check.errors}
            onChange={editor.change}
            only="line"
            lineSample={false}
            foldColors
          />
        </div>
      )}
    </div>
  );
}
