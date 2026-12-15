import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useId, useState } from "react";
import type { MarginPolicy } from "../../api/generated/MarginPolicy";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingOrderable } from "../../api/generated/TradingOrderable";
import { formatWon } from "../../lib/format";
import { invalidateOrdersOnStaleError } from "../../session/system";
import { Popover } from "../../ui/Popover";
import { assetView, depositView, type FundsCard, fundsView, loanView, MARGIN_CONFIRM_TEXT, MARGIN_LOCKED_TEXT, marginLocked } from "../../orders/order/funds";
import { listAnchorRect, listWidthIn, listWindowOf } from "./listPopover";
import { putMarginPolicy } from "./orderApi";
import { ORDERABLE_QUERY_KEY } from "./orderQueryKeys";
import { useAccountFunds } from "./useAccountFunds";

interface Props {
  readonly account: string | null;
  readonly accountText: string;
  readonly balance: TradingBalance | null;
  readonly orderable: TradingOrderable;
  readonly opener: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

interface CardProps {
  readonly card: FundsCard;
  readonly pressed: boolean;
  readonly disabled: boolean;
  readonly title?: string;
  readonly noteId?: string;
  readonly onSelect: () => void;
}

function FundsLimitCard({ card, pressed, disabled, title, noteId, onSelect }: CardProps) {
  const id = useId();
  const nameId = `${id}-name`;
  const tagId = `${id}-tag`;
  const amountId = `${id}-amount`;
  const quantityId = `${id}-quantity`;
  const describedBy = [tagId, amountId, card.quantity !== null ? quantityId : null, noteId ?? null]
    .filter((part): part is string => part !== null)
    .join(" ");

  return (
    <button
      type="button"
      className="od-funds-card"
      data-testid={`funds-${card.key}`}
      aria-pressed={pressed}
      aria-labelledby={nameId}
      aria-describedby={describedBy}
      disabled={disabled}
      title={title}
      onClick={onSelect}
    >
      <span className="od-funds-card-head">
        <i className="od-funds-card-dot" aria-hidden="true" />
        <span id={nameId}>{card.name}</span>
        <small id={tagId} className="od-funds-card-tag">{card.tag}</small>
      </span>
      <b id={amountId} className="od-funds-amount" data-testid={`funds-${card.key}-amount`}>{card.amount}</b>
      {card.quantity !== null && (
        <span id={quantityId} className="od-funds-qty" data-testid={`funds-${card.key}-quantity`} data-zero={card.zero ? "" : undefined}>
          {card.quantity}
        </span>
      )}
    </button>
  );
}

function PendingAmount({ value, failed }: { readonly value: string | null; readonly failed: boolean }) {
  if (value !== null) return value;
  return failed ? "-" : <span className="od-funds-pending" role="status" aria-label="불러오는 중" />;
}

export function FundsPopover({ account, accountText, balance, orderable, opener, onClose }: Props) {
  const client = useQueryClient();
  const lockedId = useId();
  const [confirming, setConfirming] = useState(false);
  const [requested, setRequested] = useState<MarginPolicy | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const policy = requested ?? orderable.policy;
  const locked = marginLocked(orderable.accountRate);
  const busy = requested !== null;
  const window = listWindowOf(opener.current);
  const view = fundsView(orderable);
  const [cashCard, marginCard] = view.cards;
  const reading = useAccountFunds(account);
  const funds = reading.data ?? null;
  const failed = reading.isError;
  const deposits = depositView(orderable.deposit, funds);
  const assets = balance === null ? null : assetView(balance);
  const loan = loanView(funds);

  const change = async (next: MarginPolicy) => {
    setConfirming(false);
    setFailure(null);
    setRequested(next);
    try {
      await putMarginPolicy(next, account);
      await client.invalidateQueries({ queryKey: ORDERABLE_QUERY_KEY });
    } catch (error) {
      invalidateOrdersOnStaleError(client, error);
      setFailure(error instanceof Error ? error.message : "미수 정책을 바꾸지 못했습니다");
    } finally {
      setRequested(null);
    }
  };

  return (
    <Popover solid anchor={opener} anchorRect={() => listAnchorRect(opener.current)} style={window && { width: listWidthIn(window) }} releasesClick={(target) => opener.current?.contains(target) === true} onClose={onClose} role="dialog" aria-label="계좌 자금" className="od-list-pop od-funds" data-testid="funds-panel">
      <div className="od-funds-head" data-testid="funds-title">
        <h4>계좌 자금</h4>
        <span data-testid="funds-account">{accountText}</span>
      </div>
      <div className="od-funds-sub">
        <h5>매수 가능</h5>
        <span>{view.basis}</span>
      </div>
      <div className="od-funds-cards" role="group" aria-label="미수 정책" data-testid="margin-toggle" data-policy={policy} data-scale={view.amountScale}>
        <FundsLimitCard
          card={cashCard}
          pressed={policy === "cash_only"}
          disabled={busy}
          onSelect={() => void change("cash_only")}
        />
        <FundsLimitCard
          card={marginCard}
          pressed={policy === "allow_margin"}
          disabled={busy || locked || policy === "allow_margin"}
          title={locked ? MARGIN_LOCKED_TEXT : undefined}
          noteId={locked ? lockedId : undefined}
          onSelect={() => setConfirming(true)}
        />
      </div>
      {(view.unpaid !== null || view.rates !== null) && <dl className="od-funds-facts">
        {view.unpaid !== null && (
          <div data-testid="funds-unpaid" data-danger="">
            <dt>미수금</dt>
            <dd>{view.unpaid}</dd>
          </div>
        )}
        {view.rates !== null && (
          <div data-testid="funds-rates">
            <dt>증거금률</dt>
            <dd>적용 <b>{view.rates.applied}</b><em>{view.rates.detail}</em></dd>
          </div>
        )}
      </dl>}
      <div className="od-funds-sub"><h5>예수금</h5></div>
      <dl className="od-funds-days" data-testid="funds-deposits">
        {deposits.days.map((day) => (
          <div key={day.key} data-testid={`funds-deposit-${day.key}`} data-danger={day.short ? "" : undefined}>
            <dt>{day.label}</dt>
            <dd><PendingAmount value={day.amount} failed={failed} /></dd>
            {day.change !== null && <dd className="od-funds-change">{day.change}</dd>}
          </div>
        ))}
      </dl>
      {deposits.shortage !== null && <p className="od-funds-shortage" role="alert" data-testid="funds-shortage">{deposits.shortage}</p>}
      {failed && (
        <div className="od-funds-failure" role="alert" data-testid="funds-failure">
          <span>예상 예수금을 불러오지 못했습니다</span>
          <button type="button" className="btn btn-sm" disabled={reading.isFetching} onClick={() => void reading.refetch()}>다시 시도</button>
        </div>
      )}
      {funds !== null && funds.withdrawable !== null && (
        <dl className="od-funds-facts">
          <div data-testid="funds-withdrawable">
            <dt>출금 가능</dt>
            <dd>{formatWon(funds.withdrawable)}</dd>
          </div>
        </dl>
      )}
      {assets !== null && (
        <>
          <div className="od-funds-sub"><h5>계좌 전체</h5></div>
          <dl className="od-funds-facts" data-testid="funds-assets">
            {assets.asset !== null && (
              <div data-testid="funds-asset">
                <dt>추정 자산</dt>
                <dd>{assets.asset}</dd>
              </div>
            )}
            <div data-testid="funds-evaluation">
              <dt>주식 평가금액</dt>
              <dd>{assets.evaluation}</dd>
            </div>
            <div data-testid="funds-profit" data-tone={assets.tone}>
              <dt>평가손익</dt>
              <dd>{assets.profit}{assets.profitRate !== null && <em>{assets.profitRate}</em>}</dd>
            </div>
          </dl>
        </>
      )}
      {loan !== null && (
        <>
          <div className="od-funds-sub"><h5>신용</h5></div>
          <dl className="od-funds-facts" data-testid="funds-loan">
            <div>
              <dt>융자금</dt>
              <dd>{loan.loan}</dd>
            </div>
            {loan.collateralRate !== null && (
              <div>
                <dt>담보비율</dt>
                <dd>{loan.collateralRate}</dd>
              </div>
            )}
          </dl>
        </>
      )}
      {locked && <p id={lockedId} className="od-funds-note" data-testid="margin-locked">{MARGIN_LOCKED_TEXT}</p>}
      {confirming && (
        <div className="od-funds-confirm" role="alertdialog" aria-label="미수 허용 확인" data-testid="margin-confirm">
          <p>{MARGIN_CONFIRM_TEXT}</p>
          <div className="od-funds-confirm-actions">
            <button type="button" className="btn btn-sm" onClick={() => setConfirming(false)}>그대로 두기</button>
            <button type="button" className="btn-primary btn-sm" onClick={() => void change("allow_margin")}>허용으로 바꾸기</button>
          </div>
        </div>
      )}
      {failure !== null && <p className="od-funds-note" data-tone="error" role="alert" data-testid="margin-failure">{failure}</p>}
    </Popover>
  );
}
