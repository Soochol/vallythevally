import { Link } from "react-router";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { formatLevel, signedRate } from "../market-page/marketFormat";
import { useSendSymbol } from "../pages/sendSymbol";
import { Sparkline } from "../phone-ui/Sparkline";
import { FUTURES_GROUP_NOTE, type TickerItem } from "../status/indexTicker";
import type { HomeIndexSummaryRow } from "./homeModel";

const SPARK_WIDTH = 160;
const SPARK_HEIGHT = 40;

export function HomeIndexCards({
  rows,
  receivedAt,
  futures,
}: {
  readonly rows: readonly HomeIndexSummaryRow[];
  readonly receivedAt: number | null;
  readonly futures: readonly TickerItem[];
}) {
  const sendSymbol = useSendSymbol();
  const hasData = rows.some((row) => (row.kind === "index" ? row.level !== null : row.hasData));

  return (
    <section className="home-section" data-home-section="indices" aria-label="시장 요약">
      <div className="home-section-head">
        <h2 className="home-section-title">시장 요약</h2>
        {hasData && receivedAt !== null && <DataAgeNote recordedAt={receivedAt} cadence="marketOverview" />}
        <Link to="/market" className="home-more-link">
          시장 종합 →
        </Link>
      </div>
      <ul className="home-index-cards">
        {rows.map((row) =>
          row.kind === "index" ? (
            <li key={row.id}>
              <button
                type="button"
                className="home-index-card"
                data-home-index={row.id}
                onClick={() => sendSymbol({ code: row.symbol, name: row.label })}
              >
                <span className="home-index-name">{row.label}</span>
                <span className="home-index-val num">{row.level === null ? "—" : formatLevel(row.level)}</span>
                <span className="home-index-rate num" data-tone={row.changeRate === null ? "flat" : row.direction}>
                  {row.changeRate === null ? "—" : signedRate(row.changeRate)}
                </span>
                <span className="home-index-spark">
                  {row.spark.length > 0 && (
                    <Sparkline
                      values={row.spark}
                      prevClose={row.prevClose}
                      direction={row.direction}
                      width={SPARK_WIDTH}
                      height={SPARK_HEIGHT}
                      filled
                    />
                  )}
                </span>
              </button>
            </li>
          ) : (
            <li key={row.id}>
              <div className="home-index-card" data-home-index={row.id}>
                <span className="home-index-name">{row.label}</span>
                <span className="home-index-val num">{row.valueText}</span>
                <span className="home-index-rate num" data-tone={row.direction}>
                  {row.secondaryText}
                </span>
                <span className="home-index-spark" />
              </div>
            </li>
          ),
        )}
      </ul>
      {futures.length > 0 && (
        <div className="home-futures" aria-label={`${FUTURES_GROUP_NOTE.lead} · ${FUTURES_GROUP_NOTE.trail}`} role="group">
          <p className="home-futures-title">
            <span>{FUTURES_GROUP_NOTE.lead}</span>
            <span className="home-futures-delay">{FUTURES_GROUP_NOTE.trail}</span>
          </p>
          <ul className="home-futures-cards">
            {futures.map((item) => (
              <li key={item.id}>
                <div className="home-futures-card" data-home-futures={item.id}>
                  <span className="home-futures-name">{item.label}</span>
                  <span className="home-futures-rate num" data-tone={item.tone}>
                    {item.rateText ?? "—"}
                  </span>
                  <span className="home-futures-val num">{item.priceText}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
