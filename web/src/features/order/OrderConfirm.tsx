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
  readonly stop?: true;
  readonly run: () => void;
}

const DETAIL_LABEL: Readonly<Record<OrderVerb, string>> = { 주문: "수량 · 가격", 정정: "정정 내용", 취소: "취소할 주문" };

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
          {request.amount !== null && <b className="od-confirm-amount" data-testid="order-confirm-amount">{formatWon(request.amount)}</b>}
        </p>
        <dl className="od-confirm-facts" data-testid="order-confirm-where">
          <div><dt>{DETAIL_LABEL[request.verb]}</dt>{" "}<dd data-testid="order-confirm-detail">{request.detail}</dd></div>
          <div><dt>계좌</dt>{" "}<dd>{request.account}</dd></div>
          {request.route !== null && <div><dt>주문 경로</dt>{" "}<dd>{request.route}</dd></div>}
          <div><dt>구분</dt>{" "}<dd>{request.mock ? "모의" : "실전"}</dd></div>
        </dl>
        {request.highValue && (
          <label className="od-confirm-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            1억원 이상 주문임을 확인했습니다
          </label>
        )}
      </div>
      <div className="od-confirm-actions">
        <button type="button" className="btn" onClick={onClose}>{request.verb === "취소" ? "닫기" : "취소"}</button>
        <button type="button" className="btn-primary" data-send-side={request.verb === "취소" ? undefined : request.side ?? undefined} disabled={request.highValue && !checked} onClick={() => { request.run(); onClose(); }}>{sendLabel(request)}</button>
      </div>
    </DialogFrame>
  );
}
