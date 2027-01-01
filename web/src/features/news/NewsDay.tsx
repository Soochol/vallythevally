import { type ReactNode, useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { NewsItem } from "../../api/generated/NewsItem";
import type { NewsScope } from "../../api/generated/NewsScope";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { Skeleton } from "../overlay/State";
import { TextButton } from "../ui/WindowRows";
import { NewsBody } from "./NewsBody";
import { NewsDayLine } from "./NewsDayLine";
import { formatNewsDateLabel, formatNewsTime, formatReturnRate, returnTone } from "./newsModel";
import { isFiling, type NewsStory } from "./newsStories";
import type { SafeNewsNode } from "./sanitizeNewsHtml";

export type BodyEntry =
  | { readonly status: "loading" }
  | { readonly status: "ok"; readonly pressName: string | null; readonly nodes: readonly SafeNewsNode[] }
  | { readonly status: "error" };

export interface ArticleReader {
  readonly expandedId: string | null;
  entryOf(id: string): BodyEntry | undefined;
  toggle(item: NewsItem): void;
  reload(item: NewsItem): void;
}

export interface DayLineSource {
  readonly symbol: SymbolCode;
  readonly previousClose: number;
  readonly live: boolean;
}

function pressOf(item: NewsItem, entry: BodyEntry | undefined): string {
  if (isFiling(item)) return "공시";
  return (entry?.status === "ok" ? entry.pressName : null) ?? item.pressName;
}

function NewsRow({ item, scope, more, reader, onToggle, children }: { readonly item: NewsItem; readonly scope: NewsScope; readonly more: number; readonly reader: ArticleReader; onToggle(): void; readonly children?: ReactNode }) {
  const open = reader.expandedId === item.id;
  const entry = reader.entryOf(item.id);
  return (
    <>
      <button type="button" className="news-row" aria-expanded={open} onClick={onToggle}>
        <span className="news-row-time num">{formatNewsTime(item.time)}</span>
        <span className="news-row-words">
          <span className="news-row-title">{item.title}</span>
          <span className="news-meta">
            <span>{pressOf(item, entry)}{more > 0 && ` 외 ${more}건`}</span>
            {scope === "all" && item.symbolName !== null && <span>{item.symbolName}</span>}
          </span>
        </span>
      </button>
      {open && (
        <div className="news-in">
          {entry?.status === "loading" && <Skeleton shape="line" rows={3} label="기사 본문 불러오는 중" />}
          {entry?.status === "error" && (
            <div className="news-body-error">
              <span>본문을 불러오지 못했습니다.</span>
              <TextButton onClick={() => reader.reload(item)}>다시 시도</TextButton>
            </div>
          )}
          {entry?.status === "ok" && <NewsBody nodes={entry.nodes} />}
        </div>
      )}
      {children}
    </>
  );
}

interface NewsDayProps {
  readonly date: KstDate;
  readonly stories: readonly NewsStory[];
  readonly scope: NewsScope;
  readonly rate: number | undefined;
  readonly closed: boolean;
  readonly line: DayLineSource | null;
  readonly reader: ArticleReader;
  onSelectDate(date: KstDate): void;
}

export function NewsDay({ date, stories, scope, rate, closed, line, reader, onSelectDate }: NewsDayProps) {
  const section = useRef<HTMLElement>(null);
  const [hotId, setHotId] = useState<string | null>(null);
  const pick = ({ head }: NewsStory) => {
    if (reader.expandedId !== head.id) reader.toggle(head);
    section.current?.querySelector(`[data-story="${CSS.escape(head.id)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  return (
    <section ref={section} className="news-day" data-date={date}>
      <button type="button" className="news-day-bar" title="이 날짜부터 보기" onClick={() => onSelectDate(date)}>
        <span className="news-day-label">{formatNewsDateLabel(date)}</span>
        {rate !== undefined && <span className="news-return num" data-tone={returnTone(rate)}>{formatReturnRate(rate)}</span>}
        {closed && <span className="win-tag">휴장</span>}
      </button>
      {line !== null && stories.length > 0 && <NewsDayLine {...line} date={date} stories={stories} hotId={hotId} onHot={setHotId} onPick={pick} />}
      {stories.length === 0 && <div className="news-day-empty">이날 뉴스가 없습니다</div>}
      {stories.map(({ head, rest }) => {
        const open = reader.expandedId === head.id || rest.some((item) => item.id === reader.expandedId);
        return (
          <article
            key={head.id}
            className="news-item"
            data-story={head.id}
            data-open={open ? "" : undefined}
            data-hot={hotId === head.id || undefined}
            onPointerEnter={() => setHotId(head.id)}
            onPointerLeave={() => setHotId(null)}
          >
            <NewsRow item={head} scope={scope} more={rest.length} reader={reader} onToggle={() => reader.toggle(head)} />
            {open && rest.length > 0 && (
              <div className="news-rest">
                {rest.map((item) => (
                  <NewsRow key={item.id} item={item} scope={scope} more={0} reader={reader} onToggle={() => reader.toggle(reader.expandedId === item.id ? head : item)} />
                ))}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
