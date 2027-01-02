import type { CSSProperties } from "react";
import type { MarketIndexMovers } from "../../../api/generated/MarketIndexMovers";
import { SymbolMark } from "../../list/SymbolMark";
import { useSendSymbolOrLogin } from "../../pages/openOrLogin";
import { signedRate, toneOf } from "../marketFormat";
import { moverBars, signedPointsPct } from "./breadthStories";

const MOVERS_SHOWN = 8;

export function IndexMovers({ name, title, movers }: { readonly name: string; readonly title: string; readonly movers: MarketIndexMovers }) {
  const send = useSendSymbolOrLogin();
  const { zero, bars } = moverBars(movers, MOVERS_SHOWN);
  return (
    <section className="bd-movers" aria-label={title}>
      <h3 className="page-part-title">
        {name} <span className="num" data-tone={toneOf(movers.changeRate)}>{signedRate(movers.changeRate)}</span>
      </h3>
      <div className="bd-mover bd-head ui-colhead" data-surface="page" aria-hidden="true">
        <span />
        <span>종목</span>
        <span className="bd-right">등락률</span>
        <span />
        <span className="bd-right">지수에 준 몫</span>
      </div>
      <ol aria-label="종목" style={{ "--bd-zero": `${zero}%` } as CSSProperties}>
        {bars.map(({ mover, left, width }) => (
          <li key={mover.code}>
            <button type="button" className="bd-mover num" data-home-symbol={mover.code} data-opens-chart="" onClick={(event) => send({ code: mover.code, name: mover.name }, event.currentTarget)}>
              <SymbolMark code={mover.code} name={mover.name} size="list" />
              <span className="bd-who">
                <strong>{mover.name}</strong>
              </span>
              <b data-tone={toneOf(mover.changeRate)}>{signedRate(mover.changeRate)}</b>
              <span className="bd-push" data-tone={toneOf(mover.indexPointsPct)}>
                <i style={{ left: `${left}%`, width: `${width}%` }} />
              </span>
              <span className="bd-right">{signedPointsPct(mover.indexPointsPct)}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
