import type { TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";

interface PreviewRow {
  readonly side?: "ask" | "bid";
  readonly price: string;
  readonly rate: string;
  readonly quantity?: string;
  readonly bar?: string;
}

const ROWS: readonly PreviewRow[] = [
  { side: "ask", price: "179,800", rate: "+0.90%", quantity: "2,860", bar: "40%" },
  { price: "179,700", rate: "+0.84%" },
  { side: "bid", price: "179,600", rate: "+0.79%", quantity: "3,540", bar: "50%" },
  { side: "bid", price: "179,500", rate: "+0.73%", quantity: "5,010", bar: "60%" },
];

export function TapePreview({ show }: { readonly show: TapeMatrixShow }) {
  return (
    <div className="win-card tm-prev" aria-hidden="true" data-testid="tape-preview" data-divider={show.divider ? "" : undefined}>
      <div className="tm-prev-name">
        <span>삼성전자</span>
        {show.vi && <span className="tm-prev-vi">VI</span>}
        <span className="tm-prev-last">179,600</span>
      </div>
      {ROWS.filter((row) => !show.skip || row.side !== undefined).map((row) => (
        <div key={row.price} className="tm-prev-r" data-side={row.side}>
          {show.bars && row.bar !== undefined && <i className="tm-prev-bar" style={{ width: row.bar }} />}
          <span className="tm-prev-price">{row.price}{show.rate && <small>{row.rate}</small>}</span>
          <span className="tm-prev-qty">{row.quantity}</span>
        </div>
      ))}
      {show.totals && (
        <div className="tm-prev-total">
          <span className="tm-foot-side"><span className="tm-foot-label">매도</span><b className="tm-down">503,493</b></span>
          <span className="tm-foot-side"><span className="tm-foot-label">매수</span><b className="tm-up">642,943</b></span>
        </div>
      )}
    </div>
  );
}
