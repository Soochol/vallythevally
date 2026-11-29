import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import { BASKET_LIMIT } from "./etfModel";

interface BasketDockProps {
  funds: readonly EtfFundSummary[];
  basket: readonly string[];
  basketNotice: string | null;
  onToggleBasket: (code: string) => void;
  onClearBasket: () => void;
  onShowOverlap: () => void;
}

export function BasketDock({
  funds,
  basket,
  basketNotice,
  onToggleBasket,
  onClearBasket,
  onShowOverlap,
}: BasketDockProps) {
  if (basket.length === 0) return null;
  const nameOf = (code: string) => funds.find((fund) => fund.code === code)?.name ?? code;

  return (
    <section className="etf-card etf-dock" data-kind="dock" aria-label="비교 바구니 관리">
      <div className="etf-dock-head">
        <span className="etf-basket-count" role="status">
          비교 바구니 {basket.length}/{BASKET_LIMIT}
        </span>
        <ul className="etf-basket-chips" aria-label="비교 바구니">
          {basket.map((code, index) => (
            <li key={code} className="ui-chip etf-basket-chip" data-size="xs">
              <span className="etf-basket-dot" data-slot={index} aria-hidden="true" />
              <span className="etf-basket-chip-name">{nameOf(code)}</span>
              <button
                type="button"
                aria-label={`${nameOf(code)} 비교에서 빼기`}
                onClick={() => onToggleBasket(code)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        <div className="etf-dock-actions">
          <button type="button" className="btn btn-sm" onClick={onClearBasket}>
            비우기
          </button>
          <button
            type="button"
            className="btn btn-sm etf-overlap-link"
            disabled={basket.length < 2}
            onClick={onShowOverlap}
          >
            겹침 보기
          </button>
        </div>
      </div>
      {basketNotice !== null && (
        <div className="etf-basket-notice" role="alert">
          {basketNotice}
        </div>
      )}
    </section>
  );
}
