import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useId, useMemo, useState } from "react";
import { fetchNewsArticle, fetchNewsList } from "../../api/directNews";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { NewsItem } from "../../api/generated/NewsItem";
import { fetchBarsPage } from "../../api/bars";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useFundamentals, useSymbolInfo } from "../../api/queries";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstDateOf } from "../../chart/barJump";
import { formatPrice } from "../../lib/format";
import { kstIsoDate } from "../../lib/kst";
import { isEtfOrEtn, isIndexCode, isStockCode } from "../../lib/symbol";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { StockPageLink } from "../page-rail/StockPageLink";
import { formatNewsTime } from "../news/newsModel";
import { type SafeNewsNode, sanitizeNewsHtml } from "../news/sanitizeNewsHtml";
import { EmptyState, ErrorState, MissingValue, PercentValue, PhoneTable, Skeleton } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";

const YEAR_BARS = 250;
const YEAR_WIDTH = { price: 80, date: 76, difference: 112 } as const;
const NEWS_TIME_WIDTH = 72;

function formatCapWon(won: number | null): string {
  if (won === null || !Number.isFinite(won)) return "—";
  const trillion = 1_000_000_000_000;
  const eok = 100_000_000;
  if (Math.abs(won) >= trillion) return `${(won / trillion).toFixed(1)}조`;
  return `${Math.round(won / eok).toLocaleString("ko-KR")}억`;
}

function formatRatio(value: number | null, suffix = ""): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}${suffix}`;
}

function renderSafeNode(node: SafeNewsNode, key: number): ReactNode {
  switch (node.kind) {
    case "text":
      return <Fragment key={key}>{node.text}</Fragment>;
    case "br":
      return <br key={key} />;
    case "hr":
      return <hr key={key} />;
    case "p":
      return <p key={key}>{node.children.map(renderSafeNode)}</p>;
    case "strong":
      return <strong key={key}>{node.children.map(renderSafeNode)}</strong>;
    case "em":
      return <em key={key}>{node.children.map(renderSafeNode)}</em>;
    case "ul":
      return <ul key={key}>{node.children.map(renderSafeNode)}</ul>;
    case "ol":
      return <ol key={key}>{node.children.map(renderSafeNode)}</ol>;
    case "li":
      return <li key={key}>{node.children.map(renderSafeNode)}</li>;
    case "table":
      return (
        <div key={key} className="phone-stock-news-table-wrap">
          <table>{node.children.map(renderSafeNode)}</table>
        </div>
      );
    case "thead":
      return <thead key={key}>{node.children.map(renderSafeNode)}</thead>;
    case "tbody":
      return <tbody key={key}>{node.children.map(renderSafeNode)}</tbody>;
    case "tfoot":
      return <tfoot key={key}>{node.children.map(renderSafeNode)}</tfoot>;
    case "tr":
      return <tr key={key}>{node.children.map(renderSafeNode)}</tr>;
    case "th":
      return (
        <th key={key} className="ui-colhead" colSpan={node.colSpan} rowSpan={node.rowSpan}>
          {node.children.map(renderSafeNode)}
        </th>
      );
    case "td":
      return (
        <td key={key} colSpan={node.colSpan} rowSpan={node.rowSpan}>
          {node.children.map(renderSafeNode)}
        </td>
      );
  }
}

export interface StockInfoSectionProps {
  readonly code: SymbolCode;
  readonly liveActive: boolean;
  readonly currentPrice: number | null;
}

export function StockInfoSection({
  code,
  liveActive,
  currentPrice,
}: StockInfoSectionProps) {
  const beforeConnect = useBeforeConnect();
  const isIndex = isIndexCode(code);

  if (isIndex) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title="지수는 재무와 뉴스 정보를 제공하지 않습니다" />
      </div>
    );
  }

  if (beforeConnect !== null) {
    return (
      <div className="phone-stock-section-empty">
        <BeforeConnectCard notice={beforeConnect} />
      </div>
    );
  }

  return (
    <StockInfoContent
      code={code}
      liveActive={liveActive}
      currentPrice={currentPrice}
    />
  );
}

function StockInfoContent({
  code,
  liveActive,
  currentPrice,
}: StockInfoSectionProps) {
  const fundamentals = useFundamentals(code);
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = useMemo(
    () => kstDateOf(Math.floor(serverNow(serverTimeOrigin) / 1000)),
    [serverTimeOrigin],
  );
  const [selectedNews, setSelectedNews] = useState<NewsItem | null>(null);

  const newsQuery = useQuery({
    queryKey: ["phone-stock", "news", code, today],
    queryFn: ({ signal }) => fetchNewsList({ date: today, symbol: code, cursor: null }, signal),
    enabled: liveActive,
    staleTime: 60_000,
  });

  const newsItems = newsQuery.data?.ok ? newsQuery.data.data.items : [];
  const newsFailed = newsQuery.isError || (newsQuery.data !== undefined && !newsQuery.data.ok && !newsQuery.data.cancelled);

  const info = useSymbolInfo(code).data;

  return (
    <div className="phone-stock-info-scroll" data-testid="phone-stock-info">
      <section className="phone-stock-info-block" aria-label="핵심 재무">
        {fundamentals.isPending && !fundamentals.data ? (
          <Skeleton label="핵심 재무 불러오는 중" shape="row" rows={4} />
        ) : (
          <>
            <YearRangeTable
              code={code}
              info={info}
              facts={fundamentals.data}
              currentPrice={currentPrice}
              liveActive={liveActive}
            />
            <FundamentalsGrid data={fundamentals.data} />
          </>
        )}
        {info !== undefined && isStockCode(info.code) && !isEtfOrEtn(info.kind) && <StockPageLink code={code} className="phone-stock-story-link" />}
      </section>

      <section
        className="phone-stock-info-block"
        data-testid="phone-stock-news"
        aria-label="뉴스"
      >
        <div className="phone-stock-subhead">
          <h3 className="text-m font-[600]">뉴스</h3>
        </div>

        {newsQuery.isPending ? (
          <Skeleton label="뉴스 불러오는 중" shape="row" rows={3} />
        ) : newsFailed ? (
          <ErrorState message="뉴스를 불러오지 못했습니다" retry={() => void newsQuery.refetch()} />
        ) : newsItems.length === 0 ? (
          <EmptyState kind="none" title="오늘 등록된 뉴스가 없습니다" />
        ) : (
          <PhoneTable<NewsItem>
            flow
            density="compact"
            ariaLabel="뉴스 목록"
            rows={newsItems}
            getRowKey={(item) => item.id}
            onRowClick={setSelectedNews}
            columns={[
              { key: "title", label: "제목", render: (item) => <span className="phone-stock-news-title">{item.title}</span> },
              {
                key: "time",
                label: "시각",
                numeric: true,
                width: NEWS_TIME_WIDTH,
                render: (item) => <span className="text-text-3">{formatNewsTime(item.time)}</span>,
              },
            ]}
          />
        )}
      </section>

      {selectedNews !== null && (
        <NewsArticleDialog item={selectedNews} onClose={() => setSelectedNews(null)} />
      )}
    </div>
  );
}

interface YearEdge {
  readonly key: "high" | "low";
  readonly label: string;
  readonly price: number | null;
  readonly date: string | null;
}

function YearRangeTable({
  code,
  info,
  facts,
  currentPrice,
  liveActive,
}: {
  readonly code: SymbolCode;
  readonly info: SymbolInfo | undefined;
  readonly facts: Fundamentals | undefined;
  readonly currentPrice: number | null;
  readonly liveActive: boolean;
}) {
  const venue = info?.nxtEnabled ? "combined" : "krx";
  const days = useQuery({
    queryKey: ["phone-stock", "year-bars", code, venue],
    queryFn: async ({ signal }) => {
      const page = await fetchBarsPage({ symbol: code, venue, period: "D", limit: YEAR_BARS }, signal);
      return page.current === null ? page.bars : [...page.bars, page.current];
    },
    enabled: liveActive && info !== undefined,
    staleTime: 60_000,
  }).data;
  const edgeOf = (key: YearEdge["key"], label: string, price: number | null): YearEdge => {
    const bar = price === null ? undefined : days?.findLast((day) => (key === "high" ? day.h : day.l) === price);
    return { key, label, price, date: bar === undefined ? null : kstIsoDate(bar.t).slice(2).replaceAll("-", ".") };
  };

  return (
    <div data-testid="phone-stock-52w">
      <PhoneTable<YearEdge>
        flow
        density="compact"
        ariaLabel="52주 최고와 최저"
        rows={[edgeOf("high", "최고", facts?.high52w ?? null), edgeOf("low", "최저", facts?.low52w ?? null)]}
        getRowKey={(edge) => edge.key}
        columns={[
          { key: "name", label: "52주", render: (edge) => edge.label },
          {
            key: "price",
            label: "가격",
            numeric: true,
            width: YEAR_WIDTH.price,
            render: (edge) => (edge.price === null ? <MissingValue /> : formatPrice(edge.price, false)),
          },
          {
            key: "date",
            label: "날짜",
            numeric: true,
            width: YEAR_WIDTH.date,
            render: (edge) => (edge.date === null ? <MissingValue /> : <span className="text-text-3">{edge.date}</span>),
          },
          {
            key: "gap",
            label: "지금과 차이",
            numeric: true,
            width: YEAR_WIDTH.difference,
            render: (edge) => (
              <PercentValue value={edge.price === null || currentPrice === null || edge.price <= 0 ? null : (currentPrice / edge.price - 1) * 100} />
            ),
          },
        ]}
      />
    </div>
  );
}

function NewsArticleDialog({
  item,
  onClose,
}: {
  readonly item: NewsItem;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const articleQuery = useQuery({
    queryKey: ["phone-stock", "news-article", item.date, item.seq, item.pressCode, item.categoryCode],
    queryFn: ({ signal }) =>
      fetchNewsArticle(
        {
          date: item.date,
          seq: item.seq,
          pressCode: item.pressCode,
          categoryCode: item.categoryCode,
        },
        signal,
      ),
    staleTime: 5 * 60_000,
  });

  const nodes = useMemo(
    () => (articleQuery.data?.ok ? sanitizeNewsHtml(articleQuery.data.data.bodyHtml) : []),
    [articleQuery.data],
  );
  const failed =
    articleQuery.isError ||
    (articleQuery.data !== undefined && !articleQuery.data.ok && !articleQuery.data.cancelled);

  return (
    <DialogFrame
      solid
      size="compact"
      labelledBy={titleId}
      width="w-[min(420px,calc(100vw-24px))]"
      onClose={onClose}
    >
      <div className="ui-dialog-head">
        <h2 id={titleId} className="min-w-0 flex-1 text-m font-[600]">
          {item.title}
        </h2>
        <button
          type="button"
          className="phone-stock-icon-btn"
          aria-label="닫기"
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </button>
      </div>
      <div className="phone-stock-sheet-body">
        <p className="num text-xs text-text-3">{`${item.pressName} · ${item.date} ${formatNewsTime(item.time)}`}</p>
        {articleQuery.isPending ? (
          <Skeleton label="기사를 불러오는 중" shape="line" rows={4} />
        ) : failed ? (
          <ErrorState message="기사를 불러오지 못했습니다" retry={() => void articleQuery.refetch()} />
        ) : (
          <div className="phone-stock-news-article">{nodes.map(renderSafeNode)}</div>
        )}
      </div>
    </DialogFrame>
  );
}

function FundamentalsGrid({ data }: { readonly data: Fundamentals | undefined }) {
  const items: readonly { readonly label: string; readonly value: string }[] = [
    { label: "시가총액", value: formatCapWon(data?.marketCap ?? null) },
    { label: "외국인 보유", value: formatRatio(data?.foreignExhaustionRate ?? null, "%") },
    { label: "PER", value: formatRatio(data?.per ?? null, "배") },
    { label: "PBR", value: formatRatio(data?.pbr ?? null, "배") },
    { label: "ROE", value: formatRatio(data?.roe ?? null, "%") },
    { label: "EPS", value: data?.eps != null ? `${formatPrice(data.eps, false)}원` : "—" },
    { label: "BPS", value: data?.bps != null ? `${formatPrice(data.bps, false)}원` : "—" },
  ];

  return (
    <dl className="phone-stock-funda-grid" data-testid="phone-stock-fundamentals">
      {items.map((item) => (
        <div key={item.label} className="phone-stock-funda-row">
          <dt className="text-text-3">{item.label}</dt>
          <dd className="num font-[600] text-text">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
