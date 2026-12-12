import { type FormEvent, useEffect, useId, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSelectionStore } from "../../stores/selection";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon, TrashIcon } from "../../ui/icons";
import { usePhoneStockStore } from "./store";

function formatAlertPrice(price: number): string {
  if (Number.isInteger(price)) return price.toLocaleString("ko-KR");
  return price.toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 4 });
}

export interface PhonePriceAlertSheetProps {
  readonly open: boolean;
  readonly symbol: SymbolCode;
  readonly symbolName: string;
  readonly initialPrice: number | null;
  readonly onClose: () => void;
}

export function PhonePriceAlertSheet({
  open,
  symbol,
  symbolName,
  initialPrice,
  onClose,
}: PhonePriceAlertSheetProps) {
  const titleId = useId();
  const inputId = useId();
  const priceAlerts = usePhoneStockStore((s) => s.priceAlerts);
  const addPriceAlert = usePhoneStockStore((s) => s.addPriceAlert);
  const removePriceAlert = usePhoneStockStore((s) => s.removePriceAlert);
  const [priceText, setPriceText] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPriceText(initialPrice !== null && initialPrice > 0 ? String(initialPrice) : "");
    setError(null);
  }, [open, initialPrice, symbol]);

  if (!open) return null;

  const symbolAlerts = priceAlerts.filter((item) => item.symbol === symbol);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const numeric = Number(priceText.replaceAll(",", "").trim());
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError("0보다 큰 가격을 입력해 주세요.");
      return;
    }
    const created = addPriceAlert(symbol, numeric);
    if (created === null) {
      setError("가격을 확인해 주세요.");
      return;
    }
    setError(null);
    useSelectionStore.getState().showToast(
      `${symbolName} ${formatAlertPrice(created.price)} 알림선을 저장했습니다`,
    );
    onClose();
  };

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
          가격 알림선
        </h2>
        <button
          type="button"
          className="phone-stock-icon-btn"
          aria-label="가격 알림선 닫기"
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </button>
      </div>

      <form className="phone-stock-sheet-body" onSubmit={handleSubmit}>
        <label htmlFor={inputId} className="phone-stock-sheet-label">
          {`${symbolName} 기준 가격`}
        </label>
        <div className="phone-stock-alert-form">
          <input
            id={inputId}
            type="text"
            inputMode="decimal"
            value={priceText}
            onChange={(event) => setPriceText(event.target.value)}
            placeholder="가격 입력"
            className="num phone-stock-alert-input"
            aria-invalid={error !== null || undefined}
          />
          <button type="submit" className="btn-primary phone-stock-alert-submit">
            추가
          </button>
        </div>
        {error && (
          <p role="alert" className="text-s text-danger">
            {error}
          </p>
        )}

        {symbolAlerts.length > 0 ? (
          <ul aria-label="저장된 가격 알림선" className="phone-stock-alert-list">
            {symbolAlerts.map((item) => (
              <li key={item.id} className="phone-stock-alert-item">
                <span className="num phone-stock-alert-price">{formatAlertPrice(item.price)}</span>
                <button
                  type="button"
                  className="phone-stock-icon-btn"
                  aria-label={`${formatAlertPrice(item.price)} 알림선 지우기`}
                  onClick={() => removePriceAlert(item.id)}
                >
                  <TrashIcon size={16} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="phone-stock-sheet-note">
            호가 가격을 길게 누르면 그 가격으로 알림선 입력이 열립니다.
          </p>
        )}
      </form>
    </DialogFrame>
  );
}
