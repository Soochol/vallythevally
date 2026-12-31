import { createContext, type CSSProperties, type ReactNode, useContext, useMemo, useState } from "react";
import type { MarketBrief } from "../../api/generated/MarketBrief";
import type { MarketBriefEvent } from "../../api/generated/MarketBriefEvent";
import type { MarketBriefNews } from "../../api/generated/MarketBriefNews";
import type { MarketBriefSource } from "../../api/generated/MarketBriefSource";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { ArticleDialog } from "../news/ArticleDialog";
import { useSendSymbol } from "../pages/sendSymbol";
import { scheduleWeeks, shadeOf, shortDay, sourceLabel } from "./briefModel";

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

export function StockName({ code, name }: { readonly code: string; readonly name: string }) {
  const send = useSendSymbol();
  return <button type="button" className="brief-stock" data-opens-chart="press" data-code={code} onClick={() => send({ code, name })}>{name}</button>;
}

interface SectionProps {
  readonly title: string;
  readonly said?: { readonly text: string; readonly sources: readonly string[] };
  readonly note?: string;
  readonly children?: ReactNode;
}

export function BriefSection({ title, said, note, children }: SectionProps) {
  return (
    <section className="brief-section" aria-label={title}>
      <header>
        <h2 className="page-section-title">{title}</h2>
        {said !== undefined && <p className="brief-said">{said.text} <Sources ids={said.sources} /></p>}
        {note !== undefined && <p className="brief-note">{note}</p>}
      </header>
      {children}
    </section>
  );
}

export const Shade = ({ value, children }: { readonly value: number; readonly children?: ReactNode }) => (
  <span className="brief-shade" data-tone={toneOf(value)} style={{ "--brief-shade": `${shadeOf(value)}%` } as CSSProperties}>{children}</span>
);

export function NewsRows({ items }: { readonly items: readonly MarketBriefNews[] }) {
  const { byId } = useArticles();
  return (
    <ul className="brief-news">
      {items.map(({ text, theme, source }) => (
        <li key={source}>
          <time>{byId.get(source)?.time}</time>
          <p>{text} <Sources ids={[source]} /></p>
          <span className="brief-note">{theme}</span>
        </li>
      ))}
    </ul>
  );
}

export function Schedule({ events, date }: { readonly events: readonly MarketBriefEvent[]; readonly date: string }) {
  return (
    <div className="brief-two">
      {scheduleWeeks(events, date).map((week) => (
        <section key={week.name} aria-label={week.name}>
          <h3 className="page-part-title">{week.name}</h3>
          {week.days.map(({ day, events: listed }) => (
            <div key={day} className="brief-day" data-when={day < date ? "past" : day === date ? "today" : undefined}>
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
        </section>
      ))}
    </div>
  );
}
