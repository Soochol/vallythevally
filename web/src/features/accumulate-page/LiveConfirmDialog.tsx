import { useId, useState } from "react";
import type { AccumulateBasis } from "../../api/generated/AccumulateBasis";
import type { AccumulateCycle } from "../../api/generated/AccumulateCycle";
import type { AccumulateOrderKind } from "../../api/generated/AccumulateOrderKind";
import type { AccumulateWeekday } from "../../api/generated/AccumulateWeekday";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import {
  ORDER_KIND_LABEL,
  accountLabel,
  findAccountByRef,
  formatBasis,
  formatCycle,
  formatWon,
  isAccountOrderReady,
} from "./accumulateModel";

export interface LiveConfirmTarget {
  code: string;
  symbolName: string;
  accountRef: string;
  basis: AccumulateBasis;
  amountWon: number;
  quantity: number;
  cycle: AccumulateCycle;
  weekdays: AccumulateWeekday[];
  monthDay: number | null;
  atMinute: number;
  orderKind: AccumulateOrderKind;
}

interface LiveConfirmDialogProps {
  target: LiveConfirmTarget;
  accounts: readonly OrdersAccount[];
  dailyLimitWon: number;
  busy: boolean;
  error: string | null;
  onConfirm(): void;
  onCancel(): void;
  onOpenSystemSettings(): void;
}

export function LiveConfirmDialog({
  target,
  accounts,
  dailyLimitWon,
  busy,
  error,
  onConfirm,
  onCancel,
  onOpenSystemSettings,
}: LiveConfirmDialogProps) {
  const titleId = useId();
  const [acknowledged, setAcknowledged] = useState(false);
  const account = findAccountByRef(accounts, target.accountRef);
  const accountReady = isAccountOrderReady(account);
  const accountText = account ? accountLabel(account) : target.accountRef;
  const displayName = target.symbolName || target.code;

  return (
    <DialogFrame
      solid
      size="compact"
      labelledBy={titleId}
      width="w-[min(520px,calc(100vw-24px))]"
      onClose={onCancel}
    >
      <div className="ui-dialog-head">
        <h2 id={titleId} className="min-w-0 flex-1 truncate">실주문으로 전환</h2>
        <button type="button" className="icon-btn flex-none" aria-label="닫기" onClick={onCancel}>
          <CloseIcon />
        </button>
      </div>
      <div className="acc-dlg-body">
        <p className="m-0 text-b text-text">
          ‘{displayName}’ 규칙을 모의 실행에서 실주문으로 바꿉니다.
        </p>
        <ul className="acc-confirm-list">
          <li>
            {formatCycle(target)}에 {accountText} 계좌로 {formatBasis(target)} {ORDER_KIND_LABEL[target.orderKind]} 매수 주문을 냅니다.
          </li>
          <li>브라우저를 닫아도 서버가 실행합니다.</li>
          <li>하루 전체 한도는 {formatWon(dailyLimitWon)}원이고, 전체 일시정지로 언제든 멈출 수 있습니다.</li>
          <li>모의 실행으로 쌓인 누적 수량·평단은 0에서 다시 시작하며 이월 잔여금은 유지됩니다.</li>
        </ul>
        {accountReady ? (
          <label className="acc-ack">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            <span>이 규칙이 내 계좌에서 실제 매수 주문을 낸다는 것을 확인했습니다.</span>
          </label>
        ) : (
          <div className="acc-banner acc-banner-warning" role="alert">
            <span>주문 사용이 꺼진 계좌에서는 실주문으로 전환할 수 없습니다. 시스템 설정에서 주문 사용을 켠 뒤 다시 시도하세요.</span>
            <button type="button" className="btn btn-sm" onClick={onOpenSystemSettings}>
              시스템 설정 열기
            </button>
          </div>
        )}
        {error !== null && (
          <p role="alert" className="acc-error">{error}</p>
        )}
      </div>
      <div className="ui-dialog-foot">
        <span className="acc-foot-spacer" />
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          모의로 유지
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={!accountReady || !acknowledged || busy}
          onClick={onConfirm}
        >
          실주문으로 전환
        </button>
      </div>
    </DialogFrame>
  );
}
