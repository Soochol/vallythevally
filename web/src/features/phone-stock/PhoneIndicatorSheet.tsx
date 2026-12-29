import { useEffect, useId, useState } from "react";
import { customParams, isCustom, type CustomParam } from "../../chart/indicators/custom";
import { paramProblem } from "../indicator-command/paramProblem";
import { type IndicatorKind, KINDS, QUICK_MA_PERIODS } from "../../chart/indicators/kinds";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { ensureCustomIndicators, useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { customConfigsOf, drawsNothing, isDrawable } from "../indicator-dialog/customConfig";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { usePhoneStockStore } from "./store";

const PHONE_INDICATOR_KINDS: readonly IndicatorKind[] = [
  "volume",
  "tradedValue",
  "bollinger",
  "ichimoku",
  "rsi",
  "macd",
  "stochSlow",
  "anchoredVwap",
  "volumeProfile",
];

const PHONE_FINANCIAL_KINDS: readonly IndicatorKind[] = [
  "revenue",
  "operating_income",
  "owner_roe",
  "investing_cash_flow",
  "dps",
  "debt_ratio",
];

export interface PhoneIndicatorSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

function PhoneParam({ configId, param }: { configId: string; param: CustomParam }) {
  const [text, setText] = useState(String(param.value));
  const fits = (value: string) => paramProblem(param.spec, value) === null;

  useEffect(() => {
    setText((current) => (Number(current) === param.value ? current : String(param.value)));
  }, [param.value]);

  return (
    <label className="phone-stock-ind-param">
      <span>{param.label}</span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className="ui-field w-24"
        value={text}
        aria-invalid={!fits(text)}
        onChange={(event) => {
          setText(event.target.value);
          if (fits(event.target.value)) usePhoneStockStore.getState().setCustomParam(configId, param.key, Number(event.target.value));
        }}
        onBlur={() => setText(String(param.value))}
      />
    </label>
  );
}

function PhoneCustomIndicator({ entry }: { entry: LibraryEntry }) {
  const chartSettings = usePhoneStockStore((s) => s.chartSettings);
  const config = customConfigsOf(chartSettings, entry.id)[0];
  const params = config && isCustom(config.spec) && entry.definition ? customParams({ ...config.spec, definition: entry.definition }) : [];
  return (
    <>
      <button
        type="button"
        aria-pressed={config !== undefined}
        disabled={config === undefined && !isDrawable(entry)}
        className="phone-stock-ind-row"
        onClick={() => usePhoneStockStore.getState().toggleCustomIndicator(entry)}
      >
        <span>{entry.name}</span>
        <span className="phone-stock-ind-state">{config ? "켜짐" : drawsNothing(entry) ? "그릴 것 없음" : "꺼짐"}</span>
      </button>
      {config && params.map((param) => <PhoneParam key={param.key} configId={config.id} param={param} />)}
    </>
  );
}

export function PhoneIndicatorSheet({ open, onClose }: PhoneIndicatorSheetProps) {
  const titleId = useId();
  const period = usePhoneShellStore((s) => s.period);
  const chartSettings = usePhoneStockStore((s) => s.chartSettings);
  const toggleMaPeriod = usePhoneStockStore((s) => s.toggleMaPeriod);
  const toggleIndicatorKind = usePhoneStockStore((s) => s.toggleIndicatorKind);
  const library = useCustomIndicators((s) => s.entries);

  useEffect(() => {
    if (open) void ensureCustomIndicators();
  }, [open]);

  if (!open) return null;

  const showFinancials = period === "Q" || period === "Y";

  const activeMaPeriods = new Set(
    chartSettings.indicators
      .filter((item): item is typeof item & { spec: { kind: "ma"; period: number } } => item.spec.kind === "ma")
      .map((item) => item.spec.period),
  );

  return (
    <DialogFrame
      solid
      size="compact"
      labelledBy={titleId}
      width="w-[min(420px,calc(100vw-24px))]"
      onClose={onClose}
    >
      <div className="ui-dialog-head">
        <h2 id={titleId} className="min-w-0 flex-1 text-l font-[600]">
          지표 더하기
        </h2>
        <button
          type="button"
          className="phone-stock-icon-btn"
          aria-label="지표 닫기"
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </button>
      </div>

      <div className="phone-stock-sheet-body">
        <section className="phone-stock-sheet-group">
          <h3 className="phone-stock-sheet-label">이동평균</h3>
          <div className="phone-stock-ma-grid">
            {QUICK_MA_PERIODS.map((maPeriod) => {
              const active = activeMaPeriods.has(maPeriod);
              return (
                <button
                  key={maPeriod}
                  type="button"
                  aria-pressed={active}
                  className="num phone-stock-ma-chip"
                  onClick={() => toggleMaPeriod(maPeriod)}
                >
                  {`MA ${maPeriod}`}
                </button>
              );
            })}
          </div>
        </section>

        {library.length > 0 && (
          <section className="phone-stock-sheet-group">
            <h3 className="phone-stock-sheet-label">내 지표</h3>
            <div className="phone-stock-ind-list">
              {library.map((entry) => <PhoneCustomIndicator key={entry.id} entry={entry} />)}
            </div>
          </section>
        )}

        <section className="phone-stock-sheet-group">
          <h3 className="phone-stock-sheet-label">보조 지표</h3>
          <div className="phone-stock-ind-list">
            {PHONE_INDICATOR_KINDS.map((kind) => {
              const active = chartSettings.indicators.some((item) => item.spec.kind === kind);
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={active}
                  className="phone-stock-ind-row"
                  onClick={() => toggleIndicatorKind(kind)}
                >
                  <span>{KINDS[kind].label}</span>
                  <span className="phone-stock-ind-state">{active ? "켜짐" : "꺼짐"}</span>
                </button>
              );
            })}
          </div>
        </section>

        {showFinancials && (
          <section className="phone-stock-sheet-group">
            <h3 className="phone-stock-sheet-label">재무 지표</h3>
            <div className="phone-stock-ind-list">
              {PHONE_FINANCIAL_KINDS.map((kind) => {
                const active = chartSettings.indicators.some((item) => item.spec.kind === kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={active}
                    className="phone-stock-ind-row"
                    onClick={() => toggleIndicatorKind(kind)}
                  >
                    <span>{KINDS[kind].label}</span>
                    <span className="phone-stock-ind-state">{active ? "켜짐" : "꺼짐"}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <p className="phone-stock-sheet-note">
          이 기기의 폰 차트에만 적용되며 PC 작업 영역은 바뀌지 않습니다.
        </p>
      </div>
    </DialogFrame>
  );
}
