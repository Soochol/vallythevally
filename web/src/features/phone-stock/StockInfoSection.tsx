import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useId, useMemo, useState } from "react";
import { fetchNewsArticle, fetchNewsList } from "../../api/directNews";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { NewsItem } from "../../api/generated/NewsItem";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useFundamentals } from "../../api/queries";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstDateOf } from "../../chart/barJump";
import { formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { formatNewsTime } from "../news/newsModel";
import { type SafeNewsNode, sanitizeNewsHtml } from "../news/sanitizeNewsHtml";
import { EmptyState, ErrorState, Skeleton } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";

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

function compute52wPercent(
  high52w: number | null,
  low52w: number | null,
  currentPrice: number | null,
): number | null {
  if (
    high52w === null ||
    low52w === null ||
    currentPrice === null ||
    !Number.isFinite(currentPrice) ||
    high52w <= low52w
  ) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round(((currentPrice - low52w) / (high52w - low52w)) * 100)));
}

function formatRange52w(
  high52w: number | null,
  low52w: number | null,
  currentPrice: number | null,
): string {
  if (high52w === null || low52w === null || high52w <= low52w) return "—";
  const pct = compute52wPercent(high52w, low52w, currentPrice);
  if (pct === null) {
    return `${formatPrice(low52w, false)} ~ ${formatPrice(high52w, false)}`;
  }
  return `하단 ${pct}%`;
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

  const high52w = fundamentals.data?.high52w ?? null;
  const low52w = fundamentals.data?.low52w ?? null;
  const rangePct = compute52wPercent(high52w, low52w, currentPrice);

  return (
    <div className="phone-stock-info-scroll" data-testid="phone-stock-info">
      <section className="phone-stock-info-block" aria-label="핵심 재무">
        {fundamentals.isPending && !fundamentals.data ? (
          <Skeleton label="핵심 재무 불러오는 중" shape="row" rows={4} />
        ) : (
          <>
            <div className="phone-stock-52w" data-testid="phone-stock-52w-bar">
              <div className="phone-stock-52w-labels num">
                <span>{low52w !== null ? `52주 최저 ${formatPrice(low52w, false)}` : "52주 최저 —"}</span>
                <span>{high52w !== null ? `최고 ${formatPrice(high52w, false)}` : "최고 —"}</span>
              </div>
              <div className="phone-stock-52w-track" aria-hidden="true">
                <span className="phone-stock-52w-line" />
                {rangePct !== null && (
                  <span
                    className="phone-stock-52w-marker"
                    style={{ left: `${rangePct}%` }}
                  />
                )}
              </div>
            </div>
            <FundamentalsGrid data={fundamentals.data} currentPrice={currentPrice} />
          </>
        )}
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
          <div className="phone-stock-news-list">
            {newsItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className="phone-stock-news-row"
                onClick={() => setSelectedNews(item)}
              >
                <b className="phone-stock-news-title">{item.title}</b>
                <small className="num phone-stock-news-meta">
                  {`${item.pressName} ${formatNewsTime(item.time)}`}
                </small>
              </button>
            ))}
          </div>
        )}
      </section>

      {selectedNews !== null && (
        <NewsArticleDialog item={selectedNews} onClose={() => setSelectedNews(null)} />
      )}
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

function FundamentalsGrid({
  data,
  currentPrice,
}: {
  readonly data: Fundamentals | undefined;
  readonly currentPrice: number | null;
}) {
  const items: readonly { readonly label: string; readonly value: string }[] = [
    { label: "시가총액", value: formatCapWon(data?.marketCap ?? null) },
    { label: "외국인 보유", value: formatRatio(data?.foreignExhaustionRate ?? null, "%") },
    { label: "PER", value: formatRatio(data?.per ?? null, "배") },
    { label: "PBR", value: formatRatio(data?.pbr ?? null, "배") },
    { label: "ROE", value: formatRatio(data?.roe ?? null, "%") },
    { label: "52주 위치", value: formatRange52w(data?.high52w ?? null, data?.low52w ?? null, currentPrice) },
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
