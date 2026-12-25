import { customParams, isCustom, plotStyleOf } from "../../chart/indicators/custom";
import { defaultPlotColor } from "../../chart/indicators/customResolve";
import { indicatorCssColor } from "../../chart/indicators/kinds";
import type { WindowId } from "../../layout/kinds";
import { removeEntry, type LibraryEntry } from "../../stores/customIndicators";
import { useCell } from "../../stores/layout";
import { ChevronIcon } from "../../ui/icons";
import { customConfigsOf, isDrawable } from "../indicator-dialog/customConfig";
import { CodeButton } from "./CodeButton";
import { resetCustomIndicator } from "./customActions";
import { CustomSettings } from "./CustomSettings";
import { ScrubNumber } from "./ScrubNumber";

export function CustomAddRow({ cellId, entry, rowKey, optionId, inline, current, expanded, chartBg, onPoint, onRun, onPress, onOpenField }: {
  cellId: WindowId;
  entry: LibraryEntry;
  rowKey: string;
  optionId: string;
  inline: boolean;
  current: boolean;
  expanded: boolean;
  chartBg: string;
  onPoint(): void;
  onRun(): void;
  onPress(): void;
  onOpenField(field: string): void;
}) {
  const configs = customConfigsOf(useCell(cellId).chartSettings, entry.id);
  const config = configs[0];
  const on = config !== undefined;
  const blocked = !on && !isDrawable(entry);
  const name = <><span>{entry.name}</span>{configs.length > 1 && <small>{configs.length}개</small>}{!isDrawable(entry) && <small>고칠 곳 있음</small>}</>;
  if (!inline) {
    return <li id={optionId} role="option" aria-label={entry.name} aria-selected={on} aria-checked={on} aria-disabled={blocked || undefined} data-current={current || undefined}
      className="ui-switch ia-row" data-size="sm" onMouseEnter={onPoint} onClick={onRun}>
      <span className="ia-row-name">{name}</span>
      <span aria-hidden="true" className="ui-switch-track"><span /></span>
    </li>;
  }
  const params = config && isCustom(config.spec) && entry.definition ? customParams({ ...config.spec, definition: entry.definition }) : [];
  const colors = config && entry.definition
    ? entry.definition.plots.flatMap((plot, slot) => {
      const style = plotStyleOf(config.style.plots, plot.label);
      return style?.view === "hidden" ? [] : [{ label: plot.label, color: style?.color ?? defaultPlotColor(slot) }];
    })
    : [];
  return <li role="presentation" className="ia-row ia-line" data-row-key={rowKey} data-current={current || undefined} data-expanded={expanded || undefined} onMouseEnter={onPoint} onClick={onPress}>
    <div id={optionId} role="option" aria-label={entry.name} aria-selected={on} aria-checked={on} className="ia-row-name">{name}<span aria-hidden="true" className="ia-chevron"><ChevronIcon size={11} /></span></div>
    {config && !expanded && <span className="ia-numbers">
      {params.map((param) => <ScrubNumber key={`${config.id}:${param.key}`} cellId={cellId} id={config.id} field={param.key} label={`${entry.name} ${param.label}`} text={String(param.value)} onOpen={() => onOpenField(param.key)} />)}
      <span aria-hidden="true" className="ia-dots">{colors.map(({ label, color }) => <span key={label} className="ia-ma-dot" style={{ background: indicatorCssColor(color, chartBg) }} />)}</span>
    </span>}
    <span aria-hidden="true" className="ui-switch ia-switch" data-size="sm" aria-checked={on} aria-disabled={blocked || undefined} onClick={(event) => { event.stopPropagation(); onRun(); }}>
      <span className="ui-switch-track"><span /></span>
    </span>
  </li>;
}

export function CustomFold({ cellId, entry, configId, field, onDeleted }: {
  cellId: WindowId;
  entry: LibraryEntry;
  configId: string | null;
  field: string | null;
  onDeleted(): void;
}) {
  const configs = customConfigsOf(useCell(cellId).chartSettings, entry.id);
  const config = configs.find((item) => item.id === configId) ?? configs[0];
  return (
    <section role="region" aria-label={`${entry.name} 설정`} data-indicator-detail="custom" className="ia-detail">
      <div className="ia-detail-body">
        {config
          ? <CustomSettings cellId={cellId} configId={config.id} field={field} />
          : <p className="ind-form-note">켜면 숫자와 선 모양을 바꿀 수 있습니다.</p>}
      </div>
      <div className="ip-foot">
        <button type="button" className="ip-reset" disabled={!config || !isDrawable(entry)} onClick={() => { if (config && isDrawable(entry)) resetCustomIndicator(cellId, config, entry); }}>처음 값으로</button>
        <button type="button" className="ip-reset" onClick={() => { onDeleted(); removeEntry(entry.id); }}>지우기</button>
        <CodeButton target={{ kind: "mine", indicatorId: entry.id, configId: config?.id ?? null, cellId }} />
      </div>
    </section>
  );
}
