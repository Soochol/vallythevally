import { CheckIcon } from "../icons";
import type { PhoneStockContext } from "../phone-shell/registry";
import { Badge } from "../phone-ui";
import {
  alertSourceLabel,
  formatAlertRateParts,
  formatKstClock,
  SPOOFING_COST_LABEL,
} from "./alertDomain";
import type { AlertRecord } from "./types";

export interface AlertCardProps {
  readonly record: AlertRecord;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onMarkRead: (alertId: string) => void;
}

export function AlertCard({ record, onOpenStock, onMarkRead }: AlertCardProps) {
  const rateParts = record.changeRate !== null ? formatAlertRateParts(record.changeRate) : null;
  const sourceLabel = alertSourceLabel(record.source);
  const isPaper = record.source.kind === "composite_rule" && record.source.paper;

  return (
    <article
      className="phone-alert-card"
      data-alert-card=""
      data-alert-id={record.id}
      data-alert-unread={record.read ? "false" : "true"}
      data-alert-quiet={record.quiet ? "true" : "false"}
    >
      <div className="phone-alert-card-head">
        <div className="phone-alert-card-title">
          {!record.read && <span className="phone-alert-unread-dot" aria-hidden="true" />}
          <b className="phone-alert-symbol" data-symbol-name="">
            {record.symbolName}
          </b>
          {rateParts !== null && (
            <span className="phone-alert-rate num" data-direction={rateParts.direction}>
              <span aria-hidden="true">
                {rateParts.mark}
                {rateParts.mark ? " " : ""}
                {rateParts.magnitude}
              </span>
              <span className="sr-only">{rateParts.spoken}</span>
            </span>
          )}
        </div>
        <time className="phone-alert-time num" dateTime={new Date(record.triggeredAtMs).toISOString()}>
          {formatKstClock(record.triggeredAtMs)}
        </time>
      </div>

      <div className="phone-alert-card-meta">
        <span className="phone-alert-source">{sourceLabel}</span>
        <div className="phone-alert-badges">
          {record.quiet && <Badge tone="neutral">조용한 시간</Badge>}
          {isPaper && <Badge tone="neutral">모의</Badge>}
        </div>
      </div>

      {record.evidence.length > 0 && (
        <ul className="phone-alert-evidence" aria-label="신호 근거">
          {record.evidence.map((line) => (
            <li
              key={line.id}
              className="phone-alert-evidence-item"
              data-evidence-met={line.met ? "true" : "false"}
            >
              <span className="phone-alert-evidence-mark" aria-hidden="true">
                {line.met ? <CheckIcon size={14} /> : "–"}
              </span>
              <span className="phone-alert-evidence-text">{line.text}</span>
              <span className="phone-alert-cost" data-cost={line.cost}>
                {SPOOFING_COST_LABEL[line.cost]}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="phone-alert-card-actions">
        {record.close !== null ? (
          <span className="phone-alert-price num">{record.close.toLocaleString("ko-KR")}원</span>
        ) : (
          <span className="phone-alert-price" />
        )}
        <button
          type="button"
          className="btn phone-alert-open-btn"
          onClick={() => {
            onMarkRead(record.id);
            onOpenStock(record.symbol, {
              context: {
                previewName: record.symbolName,
                previewPrice: record.close ?? undefined,
                previewChangeRate: record.changeRate ?? undefined,
              },
            });
          }}
        >
          종목 열기
        </button>
      </div>
    </article>
  );
}
