import { useState } from "react";
import type { MarketOverviewDisclosureItem } from "../../api/generated/MarketOverviewDisclosureItem";
import type { MarketOverviewDisclosureRadar } from "../../api/generated/MarketOverviewDisclosureRadar";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstIsoDate } from "../../lib/kst";
import { useMarketPro } from "../../session/marketOverview";
import { ExternalLinkIcon } from "../../ui/icons";
import { SymbolMark } from "../list/SymbolMark";
import { useSendSymbol } from "../pages/sendSymbol";
import { Badge } from "../ui/Badge";
import { CardShell, EmptyNote, Loaded, PartView, ScopeBasisBadge } from "./CardPart";
import { formatCount, signedRate, toneOf } from "./marketFormat";
import {
  dartReportUrl,
  DISCLOSURE_FILTERS,
  disclosureCategoryLabel,
  disclosureCountFor,
  disclosureTitle,
  filterDisclosures,
  formatReceiptDay,
  groupDisclosuresByDay,
  type DisclosureFilter,
} from "./proFormat";

const PRO_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-pro)" } as const;

function DisclosureRow({ item }: { item: MarketOverviewDisclosureItem }) {
  const send = useSendSymbol();
  const reportUrl = dartReportUrl(item.receiptNo);
  return (
    <li className="mk-disc-item" data-code={item.code} data-category={item.category}>
      <button type="button" className="mk-disc-row" onClick={() => send({ code: item.code, name: item.name })}>
        <SymbolMark code={item.code} name={item.name} />
        <span className="mk-disc-main">
          <strong>{item.name}</strong>
          <span className="mk-disc-report">
            <span className="mk-disc-kind">{disclosureCategoryLabel(item.category)}</span>
            {disclosureTitle(item.reportName)}
          </span>
        </span>
        <span className="mk-disc-rate mk-num" data-tone={item.changeRate === null ? "flat" : toneOf(item.changeRate)}>
          {item.changeRate === null ? "—" : signedRate(item.changeRate)}
        </span>
      </button>
      {reportUrl !== null && (
        <a className="mk-disc-source" href={reportUrl} target="_blank" rel="noopener noreferrer" aria-label={`${item.name} 공시 원문, 새 탭`}>
          원문 <ExternalLinkIcon size={12} />
        </a>
      )}
    </li>
  );
}

function DisclosureRadarBody({ radar }: { radar: MarketOverviewDisclosureRadar }) {
  const [filter, setFilter] = useState<DisclosureFilter>("all");
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = kstIsoDate(Math.floor(serverNow(serverTimeOrigin) / 1000));
  const visible = filterDisclosures(radar.items, filter);

  return (
    <div className="mk-disc-wrap">
      <div className="mk-disc-chips" role="group" aria-label="공시 유형 필터">
        {DISCLOSURE_FILTERS.map((entry) => {
          const count = disclosureCountFor(radar.items, entry.id);
          return (
            <button
              key={entry.id}
              type="button"
              className="ui-chip mk-disc-chip"
              data-size="xs"
              data-category={entry.id}
              aria-pressed={filter === entry.id}
              onClick={() => setFilter(entry.id)}
            >
              <span>{entry.label}</span>
              <span className="mk-disc-chip-count mk-num">{formatCount(count)}</span>
            </button>
          );
        })}
      </div>

      {visible.length === 0 ? (
        <EmptyNote>해당 유형의 핵심 공시가 없습니다</EmptyNote>
      ) : (
        <div className="mk-disc-list" role="group" aria-label="핵심 공시 목록">
          {groupDisclosuresByDay(visible).map((day) => {
            const label = formatReceiptDay(day.receiptDate, today);
            return (
              <section key={day.receiptDate} aria-label={`${label} 공시`}>
                <h4 className="mk-disc-day mk-num">{label}<span>{formatCount(day.items.length)}건</span></h4>
                <ul>
                  {day.items.map((item) => <DisclosureRow key={`${item.code}-${item.receiptNo || item.reportName}`} item={item} />)}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function DisclosureRadarCard({ scope, enabled }: { scope: MarketOverviewScope; enabled: boolean }) {
  const query = useMarketPro(scope, { enabled });
  const radar = query.data?.disclosures.status === "ok" ? query.data.disclosures.value : null;

  return (
    <CardShell
      title="핵심 공시 레이더"
      card="disclosures"
      basis={
        <>
          <ScopeBasisBadge scope={scope} />
          {radar !== null && (
            <span className="mk-basis-item" data-testid="disclosure-total">
              <Badge>
                {radar.totalMatched > radar.items.length
                  ? `총 ${formatCount(radar.totalMatched)}건 중 최근 ${formatCount(radar.items.length)}건`
                  : `총 ${formatCount(radar.totalMatched)}건`}
              </Badge>
            </span>
          )}
        </>
      }
    >
      <Loaded query={query} label="핵심 공시 레이더" skeleton={PRO_SKELETON}>
        {(card) => (
          <PartView part={card.disclosures} onRetry={() => void query.refetch()}>
            {(radar) => <DisclosureRadarBody radar={radar} />}
          </PartView>
        )}
      </Loaded>
    </CardShell>
  );
}
