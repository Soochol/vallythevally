import type { CSSProperties } from "react";
import type { EtfSharesSeries } from "../../../api/generated/EtfSharesSeries";
import { EmptyState } from "../../overlay/State";
import { dayText, plainWon, signedWon, toneOf } from "./etfText";
import { PageBlock } from "./PageBlock";
import { subject } from "../../../lib/josa";

const SHOWN_DAYS = 10;
const HEADLINE_DAYS = 5;
const MIN_COLLECTED_DAYS = 2;

export function cashHeadline(netFlow5dWon: number | null, days = HEADLINE_DAYS): string {
  if (netFlow5dWon === null) return "들고 난 돈";
  if (netFlow5dWon === 0) return `${days}일 동안 들고 난 돈이 없습니다`;
  return `${days}일 동안 ${subject(plainWon(netFlow5dWon))} ${netFlow5dWon > 0 ? "들어왔습니다" : "나갔습니다"}`;
}

export function FundCash({ series, startHere }: { series: EtfSharesSeries; startHere: boolean }) {
  const points = series.points.slice(-SHOWN_DAYS);
  const highest = Math.max(0, ...points.map((point) => point.netFlowWon));
  const lowest = Math.min(0, ...points.map((point) => point.netFlowWon));
  const range = highest - lowest;
  const last = points.at(-1);
  const tooFewDays = series.status.collectedDays < MIN_COLLECTED_DAYS;
  return (
    <PageBlock
      name="들고 난 돈"
      headline={cashHeadline(series.latest?.netFlow5dWon ?? null, Math.min(HEADLINE_DAYS, Math.max(1, series.status.collectedDays - 1)))}
      lead={last === undefined || tooFewDays ? undefined : `${dayText(last.date)}까지의 자료입니다.`}
      startHere={startHere}
    >
      {tooFewDays ? (
        <EmptyState kind="waiting" title="자금을 셈할 이틀치 자료를 기다리는 중입니다" />
      ) : range === 0 ? (
        <p className="eb-quiet">최근 {points.length}거래일 동안 들고 난 돈이 없습니다.</p>
      ) : (
        <ol className="eb-cash" aria-label="날짜별 자금">
          {points.map((point) => {
            const place = {
              "--eb-zero": `${(highest / range) * 100}%`,
              "--eb-size": `${(Math.abs(point.netFlowWon) / range) * 100}%`,
            } as CSSProperties;
            return (
              <li key={point.date} style={place} data-side={point.netFlowWon < 0 ? "out" : "in"}>
                <div className="eb-cash-plot">
                  {point.netFlowWon !== 0 && <i />}
                  <span className="eb-cash-value" data-tone={toneOf(point.netFlowWon)}>{point.netFlowWon === 0 ? "0" : signedWon(point.netFlowWon)}</span>
                </div>
                <span className="eb-cash-day">{dayText(point.date)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </PageBlock>
  );
}
