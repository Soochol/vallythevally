import { useRef, type ReactNode } from "react";
import type { EntryContext } from "../../api/generated/EntryContext";
import { formatEokAmount } from "../../lib/format";
import { spotRecord, type SpotRecord } from "./review";
import { clamp, formatCompactWon, formatPct, formatWon, toneClass, tradePnl, tradeRetPct } from "./journalEngine";
import { PATTERN_AXES, PATTERN_CONDITIONS, patternFilterKey, type PatternAxisId, type PatternIndex } from "./journalPatternConditions";
import { entryAxisNote, NOTE_LABELS, readEntry, wallLevels, type PatternReading, type PatternStatus } from "./journalPatternModel";
import type { JournalTrade } from "./journalTypes";
import { usePlotWidth } from "./usePlotWidth";

interface Props {
  readonly trade: JournalTrade;
  readonly reading: PatternReading | undefined;
  readonly status: PatternStatus;
  readonly requested: boolean;
  readonly afterCost: boolean;
  readonly sold: boolean;
  readonly activeKey: string | null;
  readonly periodTrades: readonly JournalTrade[];
  readonly patternIndex: PatternIndex;
  readonly onRequest: () => void;
  readonly onRetry: () => void;
  readonly onToggle: (key: string) => void;
}

interface Marker {
  readonly label: string;
  readonly value: number;
  readonly kind: "entry" | "line" | "soft";
}

const LINE_MIN_WIDTH = 260;
const LINE_HEIGHT = 74;
const LINE_PAD = 14;
const LINE_Y = 34;
const BOOK_ROWS = 5;

function present(markers: readonly (Marker | null)[]): Marker[] {
  return markers.filter((m): m is Marker => m !== null && Number.isFinite(m.value) && m.value > 0);
}

function marker(label: string, value: number | null, kind: Marker["kind"] = "line"): Marker | null {
  return value === null ? null : { label, value, kind };
}

function PriceLine({ markers, band, testId, label }: { readonly markers: readonly Marker[]; readonly band: readonly [number, number] | null; readonly testId: string; readonly label: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const width = usePlotWidth(ref, LINE_MIN_WIDTH);
  const values = [...markers.map((m) => m.value), ...(band ?? [])];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = hi > lo ? (hi - lo) * 0.04 : Math.max(1, hi * 0.01);
  const from = lo - pad;
  const to = hi + pad;
  const x = (v: number) => LINE_PAD + ((clamp(v, from, to) - from) / (to - from)) * (width - LINE_PAD * 2);
  const sorted = [...markers].sort((a, b) => a.value - b.value);
  return (
    <div ref={ref} className="jrn-ec-line">
      <svg width={width} height={LINE_HEIGHT} viewBox={`0 0 ${width} ${LINE_HEIGHT}`} role="img" aria-label={label} data-testid={testId}>
        {band !== null && <rect x={x(band[0])} y={LINE_Y - 7} width={Math.max(1, x(band[1]) - x(band[0]))} height={14} className="jrn-ec-band" />}
        <line x1={LINE_PAD} x2={width - LINE_PAD} y1={LINE_Y} y2={LINE_Y} className="jrn-ec-axis" />
        {sorted.map((m, idx) => {
          const above = idx % 2 === 0;
          const px = x(m.value);
          const anchor = px < 40 ? "start" : px > width - 40 ? "end" : "middle";
          return (
            <g key={m.label} className={`jrn-ec-mark jrn-ec-mark-${m.kind}`}>
              {m.kind === "entry" ? <circle cx={px} cy={LINE_Y} r={5} /> : <line x1={px} x2={px} y1={LINE_Y - 9} y2={LINE_Y + 9} />}
              <text x={px} y={above ? LINE_Y - 14 : LINE_Y + 24} textAnchor={anchor}>
                {m.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function BookLadder({ ctx }: { readonly ctx: EntryContext }) {
  const { asks, bids, askTotal, bidTotal } = ctx.book;
  const askWalls = wallLevels(asks);
  const bidWalls = wallLevels(bids);
  const shown = [...asks.slice(0, BOOK_ROWS), ...bids.slice(0, BOOK_ROWS)];
  const widest = Math.max(1, ...shown.map(([, qty]) => qty));
  const row = (side: "ask" | "bid", [price, qty]: readonly [number, number], wall: boolean) => (
    <div key={`${side}-${price}`} className={`jrn-ec-book-row jrn-ec-${side}`}>
      <span className={`jrn-ec-qty${wall ? " jrn-ec-wall" : ""}`} data-wall={wall ? "true" : undefined}>
        <i style={{ width: `${(qty / widest) * 100}%` }} />
        <b>{qty.toLocaleString("ko-KR")}</b>
      </span>
      <span className={`jrn-ec-price${price === ctx.price ? " jrn-ec-me" : ""}`}>{formatWon(price, false)}</span>
    </div>
  );
  return (
    <div className="jrn-ec-book" data-testid="journal-entry-book">
      {asks
        .slice(0, BOOK_ROWS)
        .map((level, at) => row("ask", level, askWalls.has(at)))
        .reverse()}
      {bids.slice(0, BOOK_ROWS).map((level, at) => row("bid", level, bidWalls.has(at)))}
      <div className="jrn-ec-book-foot">
        <span>{`총매도 ${(askTotal ?? 0).toLocaleString("ko-KR")}`}</span>
        <span>{`총매수 ${(bidTotal ?? 0).toLocaleString("ko-KR")}`}</span>
      </div>
    </div>
  );
}

function Values({ items }: { readonly items: readonly (readonly [string, string | null])[] }) {
  const shown = items.filter((item): item is readonly [string, string] => item[1] !== null);
  if (shown.length === 0) return null;
  return (
    <dl className="jrn-ec-kv">
      {shown.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function pctOf(value: number | null, base: number | null, digits = 1): string | null {
  return value === null || base === null || base <= 0 ? null : formatPct(((value - base) / base) * 100, digits);
}

function flow(value: number | null): string | null {
  return value === null || !Number.isFinite(value) ? null : formatEokAmount(value, { signed: true });
}

function amount(value: number | null): string | null {
  return value === null || !Number.isFinite(value) ? null : formatEokAmount(value);
}

function times(value: number | null): string | null {
  return value === null ? null : `${value.toFixed(value >= 10 ? 0 : 1)}배`;
}

function axisBody(axis: PatternAxisId, ctx: EntryContext): ReactNode {
  const read = readEntry(ctx);
  const d = ctx.daily;
  switch (axis) {
    case "daily": {
      const markers = present([
        marker("진입", ctx.price, "entry"),
        marker("5일", d.ma5),
        marker("20일", d.ma20),
        marker("60일", d.ma60),
        marker("120일", d.ma120),
        marker("52주 고가", d.high52w, "soft"),
      ]);
      const band = d.val !== null && d.vah !== null ? ([d.val, d.vah] as const) : null;
      return (
        <>
          {markers.length > 1 && <PriceLine markers={markers} band={band} testId="journal-entry-daily" label="진입가와 이평선·매물대·52주 고가" />}
          <Values
            items={[
              ["20일선 이격", pctOf(ctx.price, d.ma20)],
              ["52주 고가 대비", pctOf(ctx.price, d.high52w)],
              ["매물대", d.val !== null && d.vah !== null ? `${formatWon(d.val, false)}–${formatWon(d.vah, false)}` : null],
            ]}
          />
        </>
      );
    }
    case "intra": {
      const i = ctx.intraday;
      const markers = present([
        marker("진입", ctx.price, "entry"),
        marker("VWAP", i.vwapToEntry),
        marker("시가", read.dayOpen, "soft"),
        marker("전일 종가", read.prevClose, "soft"),
      ]);
      const band = i.lowToEntry !== null && i.highToEntry !== null ? ([i.lowToEntry, i.highToEntry] as const) : null;
      return (
        <>
          {band !== null && <PriceLine markers={markers} band={band} testId="journal-entry-intra" label="진입 시점까지 당일 고저와 진입가" />}
          <Values
            items={[
              ["고저 대비 위치", read.position === null ? null : `${Math.round(read.position)}%`],
              ["등락률", read.change === null ? null : formatPct(read.change, 1)],
              ["VWAP 대비", pctOf(ctx.price, i.vwapToEntry, 2)],
              ["진입 시점 거래대금", amount(i.valueWonToEntry)],
            ]}
          />
        </>
      );
    }
    case "flow": {
      const f = ctx.flow;
      return (
        <Values
          items={[
            ["진입 시점까지 프로그램", flow(f.programNetWonToEntry)],
            ["직전 10분", flow(f.programNetWonLast10m)],
            ["그 앞 30분", flow(f.programNetWonPrev30m)],
            ["하루 프로그램 (일 단위)", f.state === "approximate" ? flow(f.programNetWonDay) : null],
            ["거래대금 대비", read.programShare === null ? null : formatPct(read.programShare, 1)],
          ]}
        />
      );
    }
    case "book":
      return (
        <>
          {ctx.book.state === "measured" && <BookLadder ctx={ctx} />}
          <Values
            items={[
              ["호가비 (매도÷매수)", times(read.totalRatio)],
              ["1~3호가 비", times(read.nearRatio)],
              ["체결 직전 호가", ctx.book.snapshotAgeMs === null ? null : `${(ctx.book.snapshotAgeMs / 1000).toFixed(1)}초 전`],
            ]}
          />
        </>
      );
    case "size":
      return (
        <Values
          items={[
            ["시가총액 (지금 주식수 기준)", amount(ctx.size.marketCapWon)],
            ["평소 거래대금", amount(ctx.size.avgValueWon20d)],
          ]}
        />
      );
    case "volume":
      return (
        <Values
          items={[
            ["전일 동시간 대비", times(read.volumeRatio)],
            ["전일 거래량", times(read.prevVolumeRatio)],
            ["거래대금 순위", ctx.volume.valueRankToEntry === null ? null : `${ctx.volume.valueRankToEntry}위 / ${ctx.volume.rankedStocks ?? "–"}`],
          ]}
        />
      );
    case "market":
      return (
        <Values
          items={[
            ["지수 당일 등락", read.indexChange === null ? null : formatPct(read.indexChange, 2)],
            ["지수 20일선 이격", pctOf(ctx.market.indexPrevClose, ctx.market.indexMa20)],
          ]}
        />
      );
  }
}

function SpotLine({ record }: { readonly record: SpotRecord }) {
  if (record.count === 0) return null;
  const tone = toneClass(record.pnl);
  return (
    <span className="jrn-ec-record">
      {`${record.count}건 중 ${record.wins}건 수익, `}
      <b className={tone ? `jrn-${tone}` : ""}>{formatCompactWon(record.pnl)}</b>
    </span>
  );
}

export function JournalEntryCard({ sold, trade, reading, status, requested, afterCost, activeKey, periodTrades, patternIndex, onRequest, onRetry, onToggle }: Props) {
  const pnl = tradePnl(trade, afterCost);
  const resultShown = sold && trade.held === undefined;
  const head = (
    <div className="jrn-ec-hd">
      <h3 className="page-section-title">{`진입 자리 · ${trade.name}`}</h3>
      <span className="jrn-mute">
        {`${trade.entryDay} · 첫 매수 ${formatWon(trade.buys[0]?.price ?? 0, false)}원${resultShown ? " · 결과 " : ""}`}
        {resultShown && <b className={toneClass(pnl) ? `jrn-${toneClass(pnl)}` : ""}>{`${formatPct(tradeRetPct(trade, afterCost))} · ${formatWon(pnl)}원`}</b>}
      </span>
    </div>
  );
  const message = (text: string, action?: ReactNode) => (
    <section className="jrn-ec" data-testid="journal-entry-card" aria-label="진입 자리">
      {head}
      <div className="jrn-ec-state" data-testid="journal-entry-state">
        {text}
        {action}
      </div>
    </section>
  );
  if (status === "demo") return message("예시 매매에는 진입 자리 자료가 없습니다.");
  if (!requested) {
    return message(
      "매수 체결 순간의 일봉·분봉·호가 자리를 봅니다.",
      <button type="button" className="jrn-route-btn" data-testid="journal-entry-request" onClick={onRequest}>
        진입 자리 보기
      </button>,
    );
  }
  if (status === "error") {
    return message(
      "진입 자리를 불러오지 못했습니다.",
      <button type="button" className="jrn-route-btn" onClick={onRetry}>
        다시 시도
      </button>,
    );
  }
  if (status === "loading") return message("진입 자리를 계산하는 중입니다.");
  if (reading === undefined) return message("이 매매의 첫 매수 체결에 맞는 진입 자리가 없습니다.");

  const { context: ctx, bins } = reading;
  return (
    <section className="jrn-ec" data-testid="journal-entry-card" aria-label="진입 자리">
      {head}
      <div className="jrn-ec-grid">
        {PATTERN_AXES.map((axis) => {
          const conditions = PATTERN_CONDITIONS.filter((condition) => condition.axis === axis.id);
          const measured = conditions.some((condition) => bins.has(condition.id));
          const note = entryAxisNote(axis.id, ctx);
          return (
            <div key={axis.id} className="jrn-ec-blk" data-testid={`journal-entry-axis-${axis.id}`}>
              <h4>
                {axis.name}
                {note !== null && <small>{NOTE_LABELS[note]}</small>}
              </h4>
              {measured ? axisBody(axis.id, ctx) : <div className="jrn-ec-na">{`${note === null ? "자료 없음" : NOTE_LABELS[note]} · 이 매매는 이 축의 집계에서 뺐습니다.`}</div>}
              <div className="jrn-ec-tags">
                {conditions.map((condition) => {
                  const bin = bins.get(condition.id);
                  if (bin === undefined) {
                    return (
                      <span key={condition.id} className="jrn-ec-tag jrn-ec-tag-none" title={condition.rule}>
                        {`${condition.name} 자료 없음`}
                      </span>
                    );
                  }
                  const key = patternFilterKey(condition.id, bin);
                  return (
                    <button
                      key={condition.id}
                      type="button"
                      className="jrn-ec-tag"
                      aria-pressed={activeKey === key}
                      data-testid={`journal-entry-tag-${condition.id}`}
                      title={`${condition.name} — 누르면 같은 자리의 매매만 남깁니다`}
                      onClick={() => onToggle(key)}
                    >
                      <small>{condition.name}</small>
                      {bin}
                      {sold && <SpotLine record={spotRecord(periodTrades, patternIndex, condition.id, bin, afterCost)} />}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
