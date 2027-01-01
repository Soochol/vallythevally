import { createContext, type CSSProperties, type ReactNode, useContext, useMemo, useState } from "react";
import type { MarketBrief } from "../../api/generated/MarketBrief";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import type { MarketBriefIssue } from "../../api/generated/MarketBriefIssue";
import type { MarketBriefMove } from "../../api/generated/MarketBriefMove";
import type { MarketBriefNote } from "../../api/generated/MarketBriefNote";
import type { MarketBriefSource } from "../../api/generated/MarketBriefSource";
import type { MarketBriefStock } from "../../api/generated/MarketBriefStock";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { ArticleDialog } from "../news/ArticleDialog";
import { useSendSymbol } from "../pages/sendSymbol";
import { TableHead } from "../ui/ColHead";
import { scheduleDays, shadeOf, shortDay, sourceLabel, wonText } from "./briefModel";

interface Articles {
  readonly date: string;
  readonly byId: ReadonlyMap<string, MarketBriefSource>;
  readonly open: (source: MarketBriefSource) => void;
}

const ArticlesContext = createContext<Articles | null>(null);

export function BriefArticles({ brief, children }: { readonly brief: MarketBrief; readonly children: ReactNode }) {
  const [opened, setOpened] = useState<MarketBriefSource | null>(null);
  const articles = useMemo(() => ({ date: brief.date, byId: new Map(brief.sources.map((source) => [source.id, source])), open: setOpened }), [brief]);
  return (
    <ArticlesContext value={articles}>
      {children}
      {opened !== null && <ArticleDialog title={opened.label} from={sourceLabel(opened, brief.date)} article={opened.article} onClose={() => setOpened(null)} />}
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
      {sources.map((source) => (
        <button key={source.id} type="button" aria-label={`${sourceLabel(source, date)} ${source.label}`} onClick={() => open(source)}>{source.press}</button>
      ))}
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

export function Moves({ moves }: { readonly moves: readonly MarketBriefMove[] }) {
  if (moves.length === 0) return null;
  return <p className="brief-moves">{moves.map(({ name, percent }) => <span key={name}>{name} <Rate value={percent} /></span>)}</p>;
}

export function StockRates({ stocks }: { readonly stocks: readonly MarketBriefStock[] }) {
  return <ul className="brief-rates">{stocks.map((stock) => <li key={stock.code}><StockName {...stock} />{stock.percent !== null && <Rate value={stock.percent} />}</li>)}</ul>;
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
            {issue.stocks.length > 0 && <><h4>종목</h4><StockRates stocks={issue.stocks} /></>}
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
        {notes.map((note) => <li key={note.title}><b>{note.title}</b><div><p>{note.text} <Sources ids={note.sources} /></p>{note.themes.length > 0 && <p className="brief-moves">{note.themes.map(({ name, percent }) => <span key={name}>{name !== note.title && `${name} `}<Rate value={percent} /></span>)}</p>}</div></li>)}
      </ul>
    </BriefSection>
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

export const Shade = ({ value, children }: { readonly value: number; readonly children?: ReactNode }) => (
  <span className="brief-shade" data-tone={toneOf(value)} style={{ "--brief-shade": `${shadeOf(value)}%` } as CSSProperties}>{children}</span>
);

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
