import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import type { MarketBrief } from "../../api/generated/MarketBrief";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import type { MarketBriefIssue } from "../../api/generated/MarketBriefIssue";
import type { MarketBriefNote } from "../../api/generated/MarketBriefNote";
import type { MarketBriefSource } from "../../api/generated/MarketBriefSource";
import type { MarketBriefStock } from "../../api/generated/MarketBriefStock";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { ArticleDialog, type OpenArticle } from "../news/ArticleDialog";
import { useSendSymbol } from "../pages/sendSymbol";
import { TableHead } from "../ui/ColHead";
import { scheduleDays, shortDay, sourceLabel, wonText } from "./briefModel";

interface Articles {
  readonly date: string;
  readonly byId: ReadonlyMap<string, MarketBriefSource>;
  readonly open: (article: OpenArticle) => void;
}

const ArticlesContext = createContext<Articles | null>(null);

export function BriefArticles({ brief, children }: { readonly brief: MarketBrief; readonly children: ReactNode }) {
  const [opened, setOpened] = useState<OpenArticle | null>(null);
  const articles = useMemo(() => ({ date: brief.date, byId: new Map(brief.sources.map((source) => [source.id, source])), open: setOpened }), [brief]);
  return (
    <ArticlesContext value={articles}>
      {children}
      {opened !== null && <ArticleDialog {...opened} onClose={() => setOpened(null)} />}
    </ArticlesContext>
  );
}

function useArticles(): Articles {
  const articles = useContext(ArticlesContext);
  if (articles === null) throw new Error("BriefArticles 안에서만 쓴다");
  return articles;
}

export function Sources({ ids }: { readonly ids: readonly string[] }) {
  const { date, byId, open } = useArticles();
  const sources = ids.flatMap((id) => byId.get(id) ?? []);
  if (sources.length === 0) return null;
  return (
    <span className="brief-sources">
      {sources.map(({ article, ...source }) => {
        const from = sourceLabel(source, date);
        const label = `${from} ${source.label}`;
        return "link" in article
          ? <a key={source.id} href={article.link} target="_blank" rel="noreferrer" aria-label={`${label} 새 탭`}>{source.press}</a>
          : <button key={source.id} type="button" aria-label={label} onClick={() => open({ title: source.label, from, article })}>{source.press}</button>;
      })}
    </span>
  );
}

export const Rate = ({ value }: { readonly value: number }) => <span className="brief-rate" data-tone={toneOf(value)}>{signedRate(value)}</span>;

export const Won = ({ eok }: { readonly eok: number }) => <span className="brief-rate" data-tone={toneOf(eok)}>{wonText(eok)}</span>;

export function StockName({ code, name }: { readonly code: string; readonly name: string }) {
  const send = useSendSymbol();
  return <button type="button" className="brief-stock" data-opens-chart="press" data-code={code} onClick={() => send({ code, name })}>{name}</button>;
}

interface SectionProps {
  readonly title: string;
  readonly note?: string;
  readonly children: ReactNode;
}

export function BriefSection({ title, note, children }: SectionProps) {
  return (
    <section className="brief-section" aria-label={title}>
      <header>
        <h2 className="page-section-title">{title}</h2>
        {note !== undefined && <p className="brief-note">{note}</p>}
      </header>
      {children}
    </section>
  );
}

export function StockMove({ percent, evening }: Pick<MarketBriefStock, "percent" | "evening">) {
  if (percent === null) return null;
  return <span className="brief-move"><Rate value={percent} />{evening !== null && <><i role="img" aria-label="저녁">→</i><Rate value={evening} /></>}</span>;
}

export function StockRates({ stocks }: { readonly stocks: readonly Pick<MarketBriefStock, "code" | "name" | "percent" | "evening">[] }) {
  return <ul className="brief-rates">{stocks.map((stock) => <li key={stock.code}><StockName {...stock} /><StockMove {...stock} /></li>)}</ul>;
}

export function Issues({ title, issues }: { readonly title: string; readonly issues: readonly MarketBriefIssue[] }) {
  return (
    <BriefSection title={title}>
      <ol className="brief-issues">
        {issues.map((issue, index) => (
          <li key={issue.title}>
            <b>{index + 1}</b>
            <h3 className="page-part-title">{issue.title}</h3>
            <p>{issue.text} <Sources ids={issue.sources} /></p>
            {issue.themes.length > 0 && <><h4>테마</h4><ul className="brief-rates">{issue.themes.map(({ name, percent }) => <li key={name}>{name}<Rate value={percent} /></li>)}</ul></>}
            {issue.stocks.length > 0 && <><h4>{issue.stocks.some(({ evening }) => evening !== null) ? "종목 · 정규장 종가 → 저녁" : "종목"}</h4><StockRates stocks={issue.stocks} /></>}
          </li>
        ))}
      </ol>
    </BriefSection>
  );
}

export function Notes({ title, notes }: { readonly title: string; readonly notes: readonly MarketBriefNote[] }) {
  if (notes.length === 0) return null;
  return (
    <BriefSection title={title}>
      <ul className="brief-notes">
        {notes.map((note) => <li key={note.title}><b>{note.title}</b><p>{note.text} <Sources ids={note.sources} /></p></li>)}
      </ul>
    </BriefSection>
  );
}

export function CompanyNotes({ notes }: { readonly notes: readonly MarketBriefNote[] }) {
  return (
    <ul className="brief-company">
      {notes.map(({ title, text, stocks, sources }) => {
        const own = stocks.find(({ name }) => name === title);
        return (
          <li key={`${title}${text}`}>
            <b>{own === undefined ? title : <StockName {...own} />}</b>
            <p>{text} <Sources ids={sources} /></p>
            <div>{stocks.map((stock) => <span key={stock.code}>{stock !== own && <StockName {...stock} />} <StockMove {...stock} /></span>)}</div>
          </li>
        );
      })}
    </ul>
  );
}

interface TableProps {
  readonly title: string;
  readonly columns: readonly [string, string, string];
  readonly rows: readonly { readonly key: string; readonly cells: readonly [ReactNode, ReactNode, ReactNode] }[];
}

export function TableSection({ title, columns: [name, ...values], rows }: TableProps) {
  if (rows.length === 0) return null;
  return (
    <BriefSection title={title}>
      <table className="brief-table">
        <TableHead><tr><th scope="col">{name}</th>{values.map((value) => <th key={value} scope="col" data-align="end">{value}</th>)}</tr></TableHead>
        <tbody>{rows.map(({ key, cells: [head, middle, last] }) => <tr key={key}><th scope="row">{head}</th><td>{middle}</td><td>{last}</td></tr>)}</tbody>
      </table>
    </BriefSection>
  );
}

export function Schedule({ events }: { readonly events: readonly MarketBriefEvent[] }) {
  if (events.length === 0) return null;
  return (
    <BriefSection title="일정">
      <div className="brief-schedule">
        {scheduleDays(events).map(({ day, events: listed }) => (
          <div key={day} className="brief-day">
            <b>{shortDay(day)}</b>
            <ul>
              {listed.map((event) => (
                <li key={`${event.time}${event.name}${event.region}`} data-major={event.major ? "" : undefined}>
                  <time>{event.time}</time>
                  <span>{event.name}</span>
                  <small>{event.region}</small>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </BriefSection>
  );
}
