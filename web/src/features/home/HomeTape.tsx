import type { RankingRow } from "../../api/generated/RankingRow";
import { SymbolMark } from "../list/SymbolMark";
import { rateCell, priceCell } from "../ranking/rankingFormat";
import { HOME_TAPE_LIMIT } from "./homeModel";

export interface HomeTapeProps {
  readonly rows: readonly RankingRow[];
  readonly animate: boolean;
  readonly onPick: (row: RankingRow) => void;
}

function TapeItems({ rows, onPick, hidden }: { rows: readonly RankingRow[]; onPick: (row: RankingRow) => void; hidden: boolean }) {
  return (
    <ul className="home-tape-list" aria-hidden={hidden ? "true" : undefined}>
      {rows.map((row) => {
        const rate = rateCell(row.changeRate);
        return (
          <li key={`${row.rank}-${row.code}`}>
            <button
              type="button"
              className="home-tape-item"
              tabIndex={hidden ? -1 : undefined}
              data-home-tape-symbol={hidden ? undefined : row.code}
              onClick={() => onPick(row)}
            >
              <SymbolMark code={row.code} name={row.name} size="name" />
              <span className="home-tape-name">{row.name}</span>
              <span className="home-tape-price num">{priceCell(row.price).text}</span>
              <span className="home-tape-rate num" data-tone={rate.tone}>
                {rate.text}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function HomeTape({ rows, animate, onPick }: HomeTapeProps) {
  const shown = rows.slice(0, HOME_TAPE_LIMIT);
  if (shown.length === 0) return null;
  return (
    <div className="home-tape" role="group" aria-label="거래대금 상위" data-motion={animate ? "run" : "still"}>
      <div className="home-tape-track">
        <TapeItems rows={shown} onPick={onPick} hidden={false} />
        {animate && <TapeItems rows={shown} onPick={onPick} hidden />}
      </div>
    </div>
  );
}
