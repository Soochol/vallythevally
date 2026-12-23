import { useState } from "react";
import type { MarketOverviewDisclosureItem } from "../../api/generated/MarketOverviewDisclosureItem";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstIsoDate } from "../../lib/kst";
import { useMarketPro } from "../../session/marketOverview";
import { ExternalLinkIcon } from "../../ui/icons";
import { useSendSymbol } from "../pages/sendSymbol";
import { EmptyNote, Loaded, PartView } from "./CardPart";
import { MarketSection, type SectionFold, SectionPills } from "./MarketSection";
import { sectionOf } from "./marketSections";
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

const SECTION = sectionOf("disclosures");
const PRO_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-pro)" } as const;

function DisclosureRow({ item }: { item: MarketOverviewDisclosureItem }) {
  const send = useSendSymbol();
  const reportUrl = dartReportUrl(item.receiptNo);
  return (
    <li className="mk-disc-item" data-code={item.code} data-category={item.category}>
      <button type="button" className="mk-disc-row" onClick={() => send({ code: item.code, name: item.name })}>
        <span className="mk-disc-kind">{disclosureCategoryLabel(item.category)}</span>
        <strong>{item.name}</strong>
        <span className="mk-disc-report">{disclosureTitle(item.reportName)}</span>
        <span className="mk-disc-rate mk-num" data-tone={item.changeRate === null ? "flat" : toneOf(item.changeRate)}>
          {item.changeRate === null ? "—" : signedRate(item.changeRate)}
        </span>
      </button>
      {reportUrl !== null && (
        <a className="mk-disc-source" href={reportUrl} target="_blank" rel="noopener noreferrer" aria-label={`${item.name} 공시 원문, 새 탭`}>
          <ExternalLinkIcon size={12} />
        </a>
      )}
    </li>
  );
}

function DisclosureList({ items, filter }: { items: readonly MarketOverviewDisclosureItem[]; filter: DisclosureFilter }) {
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = kstIsoDate(Math.floor(serverNow(serverTimeOrigin) / 1000));
  const visible = filterDisclosures(items, filter);
  if (visible.length === 0) return <EmptyNote>해당 유형의 핵심 공시가 없습니다</EmptyNote>;
  return (
    <div className="mk-disc-list" role="group" aria-label="핵심 공시 목록">
      {groupDisclosuresByDay(visible).map((day) => {
        const label = formatReceiptDay(day.receiptDate, today);
        return (
          <section key={day.receiptDate} aria-label={`${label} 공시`}>
            <h3 className="mk-disc-day mk-num">{label}<span>{formatCount(day.items.length)}건</span></h3>
            <ul>
              {day.items.map((item) => <DisclosureRow key={`${item.code}-${item.receiptNo || item.reportName}`} item={item} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export function DisclosuresSection({ fold, enabled }: { fold: SectionFold; enabled: boolean }) {
  const query = useMarketPro("all", { enabled: enabled && fold.open });
  const [filter, setFilter] = useState<DisclosureFilter>("all");
  const radar = query.data?.disclosures.status === "ok" ? query.data.disclosures.value : null;
  const pills = (
    <>
      <SectionPills
        label="공시 유형 필터"
        value={filter}
        options={DISCLOSURE_FILTERS.map((entry) => ({ value: entry.id, label: entry.label, count: radar === null ? undefined : disclosureCountFor(radar.items, entry.id) }))}
        onChange={setFilter}
      />
      {radar !== null && radar.totalMatched > radar.items.length && (
        <p className="mk-hint mk-num" data-testid="disclosure-total">
          총 {formatCount(radar.totalMatched)}건 중 최근 {formatCount(radar.items.length)}건
        </p>
      )}
    </>
  );
  return (
    <MarketSection section={SECTION} fold={fold} pills={pills}>
      <Loaded query={query} label="주요 공시" skeleton={PRO_SKELETON}>
        {(card) => <PartView part={card.disclosures} onRetry={() => void query.refetch()}>{(items) => <DisclosureList items={items.items} filter={filter} />}</PartView>}
      </Loaded>
    </MarketSection>
  );
}
