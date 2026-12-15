import { useId, useState } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import { DialogFrame } from "../../ui/DialogParts";
import { formatWon } from "../market-window/format";
import { orderSideLabel } from "./orderRules";

export type OrderVerb = "주문" | "정정" | "취소";

export interface OrderConfirmRequest {
  readonly name: string;
  readonly code: string;
  readonly side: OrderSide | null;
  readonly verb: OrderVerb;
  readonly detail: string;
  readonly amount: number | null;
  readonly count: number;
  readonly highValue: boolean;
  readonly account: string;
  readonly route: string | null;
  readonly mock: boolean;
  readonly credit?: boolean;
  readonly run: () => void;
}

const badgeText = ({ side, verb, credit }: OrderConfirmRequest): string => {
  if (side === null) return verb;
  const sideText = orderSideLabel(side, credit);
  return verb === "주문" ? sideText : `${sideText} ${verb}`;
};

export const sendLabel = ({ side, verb, count, credit }: Pick<OrderConfirmRequest, "side" | "verb" | "count" | "credit">): string =>
  [side === null ? null : orderSideLabel(side, credit), count > 1 ? `${count}건` : null, verb, "보내기"].filter((word) => word !== null).join(" ");

export function OrderConfirm({ request, onClose }: { request: OrderConfirmRequest; onClose: () => void }) {
  const [checked, setChecked] = useState(false);
  const titleId = useId();
  return (
    <DialogFrame solid labelledBy={titleId} width="w-[min(420px,calc(100vw-32px))]" onClose={onClose}>
      <div className="od-confirm" data-testid="order-confirm">
        <h2 id={titleId} className="od-confirm-title">{request.highValue ? "고액 주문 확인" : `${request.verb} 확인`}</h2>
        <p className="od-confirm-symbol" data-testid="order-confirm-symbol"><b>{request.name}</b> <span>{request.code}</span></p>
        <p className="od-confirm-line">
          <span className="od-confirm-side" data-side={request.side ?? undefined}>{badgeText(request)}</span>
          <span data-testid="order-confirm-detail">{request.detail}</span>
        </p>
        {request.amount !== null && <p className="od-confirm-amount">주문금액 <b data-testid="order-confirm-amount">{formatWon(request.amount)}</b></p>}
        <p className="od-confirm-where" data-testid="order-confirm-where">
          <span>계좌 {request.account}</span>
          {request.route !== null && <span>주문 경로 {request.route}</span>}
          <span>{request.mock ? "모의" : "실전"}</span>
        </p>
        {request.highValue && (
          <label className="od-confirm-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            1억원 이상 주문임을 확인했습니다
          </label>
        )}
      </div>
      <div className="od-confirm-actions">
        <button type="button" className="btn" onClick={onClose}>{request.verb === "취소" ? "닫기" : "취소"}</button>
        <button type="button" className="btn-primary" disabled={request.highValue && !checked} onClick={() => { request.run(); onClose(); }}>{sendLabel(request)}</button>
      </div>
    </DialogFrame>
  );
}
