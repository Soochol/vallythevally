interface Props {
  readonly rate: boolean;
  readonly divider: boolean;
  readonly skipSpreadGap: boolean;
  readonly averageDot: boolean;
  readonly highlight: boolean;
}

interface PreviewRow {
  readonly price: string;
  readonly rate: string;
  readonly ask?: string;
  readonly bid?: string;
  readonly trade?: string;
  readonly large?: true;
  readonly current?: true;
  readonly average?: true;
}

const ROWS: readonly PreviewRow[] = [
  { price: "179,900", rate: "+0.95%", ask: "4,120" },
  { price: "179,800", rate: "+0.90%", ask: "2,860" },
  { price: "179,700", rate: "+0.84%" },
  { price: "179,600", rate: "+0.79%", bid: "3,540", trade: "+600", large: true, current: true },
  { price: "179,500", rate: "+0.73%", bid: "5,010", trade: "+12", average: true },
];

const isGap = (row: PreviewRow): boolean => row.ask === undefined && row.bid === undefined;

export function LadderPreview({ rate, divider, skipSpreadGap, averageDot, highlight }: Props) {
  return (
    <div className="win-card lad-prev" aria-hidden="true" data-testid="ladder-preview" data-divider={divider ? "" : undefined}>
      {ROWS.filter((row) => !skipSpreadGap || !isGap(row)).map((row) => (
        <div key={row.price} className="lad-prev-r" data-gap={isGap(row) ? "" : undefined}>
          <span className={row.trade === undefined ? "lad-prev-ask" : "lad-prev-trade"} data-hl={highlight && row.large ? "" : undefined}>{row.ask ?? row.trade}</span>
          <span className="lad-prev-price" data-current={row.current ? "" : undefined}>
            {averageDot && row.average && <i className="lad-prev-dot" />}
            {row.price}
            {rate && <small>{row.rate}</small>}
          </span>
          <span className="lad-prev-bid">{row.bid}</span>
        </div>
      ))}
    </div>
  );
}
