import { useId } from "react";
import { type IndicatorKind, KINDS } from "../../chart/indicators/kinds";
import { QUICK_MA_PERIODS } from "../indicator-command/model";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { usePhoneStockStore } from "./store";

const PHONE_INDICATOR_KINDS: readonly IndicatorKind[] = [
  "volume",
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

export function PhoneIndicatorSheet({ open, onClose }: PhoneIndicatorSheetProps) {
  const titleId = useId();
  const period = usePhoneShellStore((s) => s.period);
  const chartSettings = usePhoneStockStore((s) => s.chartSettings);
  const toggleMaPeriod = usePhoneStockStore((s) => s.toggleMaPeriod);
  const toggleIndicatorKind = usePhoneStockStore((s) => s.toggleIndicatorKind);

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
