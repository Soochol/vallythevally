import { useState } from "react";
import { type EtfSharesDays, useEtfShares } from "../../api/etf";
import type { EtfSharesPoint } from "../../api/generated/EtfSharesPoint";
import { ApiRequestError } from "../../api/http";
import { PhoneTable } from "../phone-ui";
import { Badge } from "../ui/Badge";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { Failure, Loading, Notice } from "./EtfStates";
import { SharesNotConfiguredCard, SharesStatusBanner } from "./SharesStatusCard";
import {
  flowDirectionOf,
  formatAumWon,
  formatFlowWon,
  formatSharesCount,
  formatSignedPercent,
} from "./etfModel";
import type { SharesDaysOption, SharesUrlState } from "./etfUrlState";
import { Eok, SignedEok } from "./PhoneEtfCells";

const LEDGER_VISIBLE_ROWS = 10;
const SHARES_PER_MAN = 10_000;

const DAYS_CHOICES: readonly SegmentedOption<SharesDaysOption>[] = [
  { value: "20", label: "20일" },
  { value: "60", label: "60일" },
  { value: "120", label: "120일" },
];

export const toSharesDays = (value: SharesDaysOption): EtfSharesDays =>
  value === "20" ? 20 : value === "120" ? 120 : 60;

interface SharesTabProps {
  code: string;
  state: SharesUrlState;
  onChange: (next: SharesUrlState) => void;
  onOpenList: () => void;
  onOpenHistory: () => void;
}

export function SharesTab({ code, state, onChange, onOpenList, onOpenHistory }: SharesTabProps) {
  const [showAllLedger, setShowAllLedger] = useState(false);
  const series = useEtfShares(code, toSharesDays(state.days));
  const points = series.data?.points ?? [];

  if (series.isPending) return <Loading label="상장좌수·자금 흐름을 불러오는 중입니다" />;
  if (series.isLoadingError) {
    const missing = series.error instanceof ApiRequestError && series.error.code === "not_found";
    return missing ? (
      <Notice title="상장좌수 자료가 없는 ETF입니다" role="alert">
        {code} 코드의 KRX 상장좌수 자료를 찾지 못했습니다.
      </Notice>
    ) : (
      <Failure what="상장좌수·자금 흐름" retry={() => void series.refetch()} />
    );
  }

  const { status, inCatalog, latest } = series.data;

  if (status.state === "not_configured") {
    return <SharesNotConfiguredCard />;
  }

  if (latest === null || points.length === 0) {
    return (
      <>
        <SharesStatusBanner status={status} />
        <Notice title="상장좌수 시계열이 아직 없습니다">
          KRX 일별매매정보를 받으면 날짜별 상장좌수와 순자금 유출입이 여기에 표시됩니다.
        </Notice>
      </>
    );
  }

  const prevPoint = points.length >= 2 ? points[points.length - 2]! : latest;
  const lastPoint = points[points.length - 1]!;
  const daySharePct =
    prevPoint.listedShares > 0 && !lastPoint.splitAdjusted
      ? (lastPoint.shareDelta / prevPoint.listedShares) * 100
      : null;
  const newestFirst = points.toReversed();
  const shownLedger = showAllLedger ? newestFirst : newestFirst.slice(0, LEDGER_VISIBLE_ROWS);

  return (
    <>
      <SharesStatusBanner status={status} />

      <dl className="phone-etf-kv" aria-label="상장좌수 요약">
        <div>
          <dt>현재 상장좌수</dt>
          <dd>
            {formatSharesCount(latest.listedShares)}
            <small>
              전일 대비 {formatSharesCount(lastPoint.shareDelta, true)} ({formatSignedPercent(daySharePct)})
            </small>
          </dd>
        </div>
        <div>
          <dt>순자산총액</dt>
          <dd>
            {formatAumWon(latest.aumWon)}
            <small>NAV {Math.round(latest.nav).toLocaleString("ko-KR")}원</small>
          </dd>
        </div>
        <div>
          <dt>5일 순유입</dt>
          <dd>
            <span data-direction={flowDirectionOf(latest.netFlow5dWon)}>{formatFlowWon(latest.netFlow5dWon, true)}</span>
            <small>좌수 {formatSignedPercent(latest.shareChange5dPct)}</small>
          </dd>
        </div>
        <div>
          <dt>20일 순유입</dt>
          <dd>
            <span data-direction={flowDirectionOf(latest.netFlow20dWon)}>{formatFlowWon(latest.netFlow20dWon, true)}</span>
            <small>좌수 {formatSignedPercent(latest.shareChange20dPct)}</small>
          </dd>
        </div>
      </dl>

      <Segmented
        label="시계열 기간"
        options={DAYS_CHOICES}
        value={state.days}
        onChange={(days) => onChange({ ...state, days })}
      />

      <section className="phone-etf-section" aria-label="일별 상장좌수 원장">
        <p className="phone-etf-sec-meta">일별 내역 ({points.length}영업일)</p>
        <PhoneTable<EtfSharesPoint>
          flow
          density="compact"
          className="phone-etf-table"
          ariaLabel="일별 상장좌수 내역"
          rows={shownLedger}
          getRowKey={(point) => point.date}
          rowData={(point) => ({ "data-date": point.date })}
          columns={[
            {
              key: "date",
              label: "날짜",
              render: (point) => (
                <>
                  <span className="phone-etf-name">{point.date.slice(5)}</span>
                  {point.splitAdjusted && <Badge tone="warning">분할</Badge>}
                </>
              ),
            },
            { key: "shares", label: "좌수 만", numeric: true, width: 74, render: (point) => Math.round(point.listedShares / SHARES_PER_MAN).toLocaleString("ko-KR") },
            { key: "flow", label: "순유입 억", numeric: true, width: 82, render: (point) => <SignedEok won={point.splitAdjusted ? 0 : point.netFlowWon} /> },
            { key: "aum", label: "순자산 억", numeric: true, width: 82, render: (point) => <Eok won={point.aumWon} /> },
          ]}
        />
        {newestFirst.length > LEDGER_VISIBLE_ROWS && (
          <button
            type="button"
            className="phone-etf-btn"
            aria-expanded={showAllLedger}
            onClick={() => setShowAllLedger(!showAllLedger)}
          >
            {showAllLedger ? `상위 ${LEDGER_VISIBLE_ROWS}개만 보기` : `모두 보기 (${newestFirst.length}개)`}
          </button>
        )}
        <div className="phone-etf-chip-wrap">
          <button type="button" className="phone-etf-btn" onClick={onOpenList}>
            ETF 목록 보기
          </button>
          {inCatalog && (
            <button type="button" className="phone-etf-btn" onClick={onOpenHistory}>
              바뀐 종목 보기
            </button>
          )}
        </div>
      </section>
    </>
  );
}
