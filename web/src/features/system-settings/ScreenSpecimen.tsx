import type { CSSProperties } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { densitySpec, pairRowHeightPx } from "../../persist/density";
import { useDensity, useLadderDensity } from "../../stores/ui";
import { CandleFigure } from "../ui/ThemeThumbnail";
import { DIRECTION_TEXT, LIST_PAIR_ROW_HEIGHT, PairCell, SignedText, SymbolName, type ChangeDirection } from "../list/listRow";
import { ladderLineCaption, listLineCaption, PHONE_LADDER_ROW_PX, renderedLineCount, SPECIMEN_FRAME_PX, SPECIMEN_LADDER_LINES } from "./specimenLines";

interface ListSample {
  readonly name: string;
  readonly tradedValue: string;
  readonly price: string;
  readonly rate: string;
  readonly direction: ChangeDirection;
}

interface LadderSample {
  readonly price: string;
  readonly quantity: string;
  readonly ratio: number;
}

const LIST_SAMPLES: readonly ListSample[] = [
  { name: "삼성전자", tradedValue: "2,412억", price: "71,200", rate: "+1.42%", direction: "up" },
  { name: "SK하이닉스", tradedValue: "1,987억", price: "198,500", rate: "-0.76%", direction: "down" },
  { name: "NAVER", tradedValue: "642억", price: "214,000", rate: "+2.03%", direction: "up" },
  { name: "카카오", tradedValue: "418억", price: "38,450", rate: "-1.15%", direction: "down" },
  { name: "현대차", tradedValue: "803억", price: "245,000", rate: "+0.41%", direction: "up" },
  { name: "기아", tradedValue: "566억", price: "112,300", rate: "0.00%", direction: "flat" },
  { name: "셀트리온", tradedValue: "377억", price: "176,800", rate: "-2.27%", direction: "down" },
  { name: "LG화학", tradedValue: "290억", price: "342,000", rate: "+0.29%", direction: "up" },
  { name: "POSCO홀딩스", tradedValue: "251억", price: "391,500", rate: "-0.38%", direction: "down" },
  { name: "KB금융", tradedValue: "233억", price: "78,600", rate: "+0.90%", direction: "up" },
];

const ASK_SAMPLES: readonly LadderSample[] = [
  { price: "71,700", quantity: "8,210", ratio: 0.3 },
  { price: "71,600", quantity: "12,040", ratio: 0.45 },
  { price: "71,500", quantity: "22,380", ratio: 0.8 },
  { price: "71,400", quantity: "9,120", ratio: 0.35 },
  { price: "71,300", quantity: "4,902", ratio: 0.2 },
];

const BID_SAMPLES: readonly LadderSample[] = [
  { price: "71,200", quantity: "15,330", ratio: 0.55 },
  { price: "71,100", quantity: "27,110", ratio: 1 },
  { price: "71,000", quantity: "11,870", ratio: 0.42 },
  { price: "70,900", quantity: "19,400", ratio: 0.7 },
  { price: "70,800", quantity: "6,250", ratio: 0.25 },
];

const LADDER_COLUMNS = "minmax(0, 1fr) var(--sys-spec-price-col) minmax(0, 1fr)";

const frameStyle: CSSProperties = { height: SPECIMEN_FRAME_PX };

function ListLine({ sample }: { sample: ListSample }) {
  return (
    <li data-specimen-row="list" className={`grid ${LIST_PAIR_ROW_HEIGHT} items-center gap-x-2 px-[var(--win-pad-x)]`} style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }}>
      <PairCell top={<SymbolName name={sample.name} />} bottom={sample.tradedValue} />
      <PairCell
        align="end"
        top={<span data-cell="price" className="whitespace-nowrap text-row font-[500] text-text">{sample.price}</span>}
        bottom={<SignedText direction={sample.direction}>{sample.rate}</SignedText>}
      />
    </li>
  );
}

function LadderLine({ sample, side }: { sample: LadderSample; side: "ask" | "bid" }) {
  const quantity = (
    <div className="mw-qty" data-side={side}>
      <div className="mw-qty-bar" style={{ transform: `scaleX(${sample.ratio})` }} />
      <span className="mw-qty-value text-text-2">{sample.quantity}</span>
    </div>
  );
  return (
    <div className="mw-lr" data-specimen-row="ladder" data-side={side} style={{ gridTemplateColumns: LADDER_COLUMNS }}>
      {side === "ask" ? quantity : <div className="mw-qty" data-side="ask" />}
      <span className={`text-center font-[500] ${DIRECTION_TEXT.up}`}>{sample.price}</span>
      {side === "bid" ? quantity : <div className="mw-qty" data-side="bid" />}
    </div>
  );
}

export function ScreenSpecimen() {
  const density = useDensity();
  const ladderDensity = useLadderDensity();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const listRowPx = pairRowHeightPx(density);
  const ladderRowPx = desktop ? densitySpec(ladderDensity).ladderRowPx : PHONE_LADDER_ROW_PX;
  const listLines = LIST_SAMPLES.slice(0, renderedLineCount(listRowPx, LIST_SAMPLES.length));
  const ladderLines = [...ASK_SAMPLES.map((sample) => ({ sample, side: "ask" as const })), ...BID_SAMPLES.map((sample) => ({ sample, side: "bid" as const }))].slice(0, SPECIMEN_LADDER_LINES);

  return (
    <div className="sys-screen-fig" data-testid="screen-specimen">
      <figure>
        <figcaption>
          <span>차트</span>
        </figcaption>
        <div className="sys-spec-frame sys-spec-chart" data-testid="specimen-chart-frame" aria-hidden="true" style={frameStyle}>
          <CandleFigure />
        </div>
      </figure>
      <figure>
        <figcaption>
          <span>관심종목</span>
          <em data-testid="specimen-list-count">{listLineCaption(listRowPx)}</em>
        </figcaption>
        <ul className="sys-spec-frame" data-testid="specimen-list-frame" aria-hidden="true" style={frameStyle}>
          {listLines.map((sample) => (
            <ListLine key={sample.name} sample={sample} />
          ))}
        </ul>
      </figure>
      <figure>
        <figcaption>
          <span>10호가</span>
          <em data-testid="specimen-ladder-count">{ladderLineCaption(ladderRowPx)}</em>
        </figcaption>
        <div className="bk sys-spec-frame sys-spec-ladder" data-testid="specimen-ladder-frame" data-ladder-density={ladderDensity} aria-hidden="true" style={frameStyle}>
          {ladderLines.map(({ sample, side }) => (
            <LadderLine key={sample.price} sample={sample} side={side} />
          ))}
        </div>
      </figure>
    </div>
  );
}
