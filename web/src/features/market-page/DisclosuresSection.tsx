import { useState } from "react";
import type { MarketOverviewDisclosureItem } from "../../api/generated/MarketOverviewDisclosureItem";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstIsoDate } from "../../lib/kst";
import { useMarketPro } from "../../session/marketOverview";
import { ExternalLinkIcon } from "../../ui/icons";
import { useSendSymbol } from "../pages/sendSymbol";
import { EmptyNote, Loaded, PartView } from "./CardPart";
import { Segmented } from "../ui/Segmented";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { formatCount, signedRate, toneOf } from "./marketFormat";
import {
  dartReportUrl,
  DISCLOSURE_FILTERS,
  disclosureCategoryLabel,
  disclosureCountFor,
  filterDisclosures,
  formatReceiptDay,
  groupDisclosuresByDay,
  isCorrection,
  mergeSameDisclosures,
  type DisclosureEntry,
  type DisclosureFilter,
} from "./proFormat";

const SECTION = sectionOf("disclosures");
const PRO_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-pro)" } as const;

function DisclosureRow({ entry }: { entry: DisclosureEntry }) {
  const { latest: item, title, count } = entry;
  const send = useSendSymbol();
  const reportUrl = dartReportUrl(item.receiptNo);
  return (
    <li className="mk-disc-item" data-code={item.code} data-category={item.category}>
      <button type="button" className="mk-disc-row" data-opens-chart="" onClick={() => send({ code: item.code, name: item.name })}>
        <span className="mk-disc-kind">{disclosureCategoryLabel(item.category)}</span>
        <strong data-symbol-name="">{item.name}</strong>
        <span className="mk-disc-report" title={item.reportName}>{title}{count > 1 && <small className="mk-num">{formatCount(count)}건</small>}</span>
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

function DisclosureDays({ title, items, today }: { title: string; items: readonly MarketOverviewDisclosureItem[]; today: string }) {
  return (
    <div className="mk-disc-list" role="group" aria-label={title}>
      <h3 className="page-part-title">{title}</h3>
      {groupDisclosuresByDay(items).map((day) => {
        const label = formatReceiptDay(day.receiptDate, today);
        return (
          <section key={day.receiptDate} aria-label={`${label} ${title}`}>
            <h4 className="mk-disc-day mk-num">{label}<span>{formatCount(day.items.length)}건</span></h4>
            <ul>
              {mergeSameDisclosures(day.items).map((entry) => <DisclosureRow key={`${entry.latest.code}-${entry.title}`} entry={entry} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function DisclosureList({ items, filter }: { items: readonly MarketOverviewDisclosureItem[]; filter: DisclosureFilter }) {
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = kstIsoDate(Math.floor(serverNow(serverTimeOrigin) / 1000));
  const visible = filterDisclosures(items, filter);
  if (visible.length === 0) return <EmptyNote>해당 유형의 핵심 공시가 없습니다</EmptyNote>;
  const fresh = visible.filter((item) => !isCorrection(item.reportName));
  const corrected = visible.filter((item) => isCorrection(item.reportName));
  return (
    <div className="mk-disc-columns" data-solo={fresh.length === 0 || corrected.length === 0 ? "" : undefined}>
      {fresh.length > 0 && <DisclosureDays title="새 공시" items={fresh} today={today} />}
      {corrected.length > 0 && <DisclosureDays title="고친 공시" items={corrected} today={today} />}
    </div>
  );
}

export function DisclosuresSection({ enabled }: { enabled: boolean }) {
  const query = useMarketPro("all", { enabled });
  const [filter, setFilter] = useState<DisclosureFilter>("all");
  const radar = query.data?.disclosures.status === "ok" ? query.data.disclosures.value : null;
  const actions = (
    <Segmented<DisclosureFilter>
      label="공시 유형 필터"
      mode="pressed"
      size="sm"
      value={filter}
      options={DISCLOSURE_FILTERS.map(({ id, label }) => ({ value: id, label: radar === null ? label : `${label} ${formatCount(disclosureCountFor(radar.items, id))}` }))}
      onChange={setFilter}
    />
  );
  const meta = (
    <>
      {radar !== null && radar.totalMatched > radar.items.length && (
        <span className="mk-num" data-testid="disclosure-total">
          총 {formatCount(radar.totalMatched)}건 중 최근 {formatCount(radar.items.length)}건
        </span>
      )}
    </>
  );
  return (
    <MarketSection section={SECTION} actions={actions} meta={meta}>
      <Loaded query={query} label="주요 공시" skeleton={PRO_SKELETON}>
        {(card) => <PartView part={card.disclosures} onRetry={() => void query.refetch()}>{(items) => <DisclosureList items={items.items} filter={filter} />}</PartView>}
      </Loaded>
    </MarketSection>
  );
}
