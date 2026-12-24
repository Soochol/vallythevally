import { type ReactNode, useMemo } from "react";
import { WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import { formatWhole, sampleRandom, SAMPLE_BROKERS, SAMPLE_INVESTORS, SAMPLE_NEWS, SAMPLE_STOCKS, SAMPLE_THEMES } from "./pictureSamples";
import "./window-picture.css";

const HEAD_H = 32;
const ROW_H = 26;
const LADDER_ROW_H = 22;
const BAR_ROW_H = 30;
const LADDER_BASE = 187_000;

type Size = { readonly w: number; readonly h: number };
type Tone = "up" | "down" | undefined;

const toneOf = (value: string): Tone => (value.startsWith("-") ? "down" : "up");

function CandlePicture({ w, h }: Size) {
  const paths = useMemo(() => {
    const random = sampleRandom(41);
    const count = Math.max(24, Math.floor(w / 9));
    let price = 60;
    const bars = Array.from({ length: count }, (_, index) => {
      const open = price;
      const close = open + (random() - 0.49) * 9 + Math.sin(index / 11 + 41) * 1.5;
      price = close;
      return { open, close, high: Math.max(open, close) + random() * 3, low: Math.min(open, close) - random() * 3, volume: random() };
    });
    const top = Math.max(...bars.map((bar) => bar.high));
    const bottom = Math.min(...bars.map((bar) => bar.low));
    const priceH = h * 0.74;
    const volumeH = h * 0.2;
    const step = w / count;
    const width = Math.max(2, step * 0.62);
    const x = (index: number) => (index + 0.5) * step;
    const y = (value: number) => 8 + ((top - value) / (top - bottom)) * (priceH - 14);
    const drawn = { up: "", down: "", upWick: "", downWick: "", upVolume: "", downVolume: "" };
    bars.forEach((bar, index) => {
      const side = bar.close >= bar.open ? "up" : "down";
      const bodyTop = y(Math.max(bar.open, bar.close));
      const bodyH = Math.max(1, Math.abs(y(bar.open) - y(bar.close)));
      const left = (x(index) - width / 2).toFixed(1);
      const volume = ((bar.volume * 0.7 + 0.15) * volumeH).toFixed(1);
      drawn[side] += `M${left} ${bodyTop.toFixed(1)}h${width.toFixed(1)}v${bodyH.toFixed(1)}h-${width.toFixed(1)}z`;
      drawn[`${side}Wick`] += `M${x(index).toFixed(1)} ${y(bar.high).toFixed(1)}V${y(bar.low).toFixed(1)}`;
      drawn[`${side}Volume`] += `M${left} ${h}v-${volume}h${width.toFixed(1)}v${volume}z`;
    });
    const average = (span: number) => bars.slice(span).map((_, offset) => {
      const index = offset + span;
      const mean = bars.slice(index - span + 1, index + 1).reduce((sum, bar) => sum + bar.close, 0) / span;
      return `${offset ? "L" : "M"}${x(index).toFixed(1)} ${y(mean).toFixed(1)}`;
    }).join("");
    return { ...drawn, short: average(5), long: average(14) };
  }, [w, h]);
  return (
    <svg width={w} height={h}>
      <path d={paths.upVolume} fill="var(--candle-up-vol)" />
      <path d={paths.downVolume} fill="var(--candle-down-vol)" />
      <path d={paths.upWick} stroke="var(--candle-up)" />
      <path d={paths.downWick} stroke="var(--candle-down)" />
      <path d={paths.up} fill="var(--candle-up)" />
      <path d={paths.down} fill="var(--candle-down)" />
      <path d={paths.short} stroke="var(--ind-1)" fill="none" />
      <path d={paths.long} stroke="var(--ind-3)" fill="none" />
    </svg>
  );
}

function LinePicture({ w, h, lines }: Size & { readonly lines: readonly { readonly seed: number; readonly color: string }[] }) {
  const points = 90;
  return (
    <svg width={w} height={h}>
      {lines.map(({ seed, color }) => {
        const random = sampleRandom(seed);
        let value = 50;
        const path = Array.from({ length: points }, (_, index) => {
          value += (random() - 0.47) * 7;
          const y = h - 8 - (Math.max(0, Math.min(100, value)) / 100) * (h - 16);
          return `${index ? "L" : "M"}${((index * w) / (points - 1)).toFixed(1)} ${y.toFixed(1)}`;
        }).join("");
        return <path key={seed} d={path} fill="none" stroke={color} strokeWidth={1.6} />;
      })}
    </svg>
  );
}

function LadderPicture({ h, seed }: { readonly h: number; readonly seed: number }) {
  const random = sampleRandom(seed);
  const rows = Math.max(2, Math.floor(h / LADDER_ROW_H));
  const middle = Math.floor(rows / 2);
  return Array.from({ length: rows }, (_, index) => {
    const ask = index < middle;
    const quantity = Math.round(random() * 2800 + 90);
    const bar = <span className="wp-qty" data-side={ask ? "ask" : "bid"}><i style={{ width: `${Math.min(92, quantity / 30)}%` }} /><b>{formatWhole(quantity)}</b></span>;
    return (
      <div key={index} className="wp-ladder">
        {ask ? bar : <span />}
        <b data-tone={ask ? "up" : "down"}>{formatWhole(LADDER_BASE + (middle - index) * 100)}</b>
        {ask ? <span /> : bar}
      </div>
    );
  });
}

function TapePicture({ h, value }: { readonly h: number; readonly value: "quantity" | "change" }) {
  const random = sampleRandom(value === "quantity" ? 131 : 173);
  return (
    <>
      <div className="wp-row wp-head"><span>시각</span><span>{value === "quantity" ? "체결량" : "순매수 증감"}</span></div>
      {Array.from({ length: Math.ceil(h / ROW_H) }, (_, index) => {
        const rising = random() > 0.45;
        const amount = formatWhole(Math.round(random() * random() * 900 + 1));
        return (
          <div key={index} className="wp-row">
            <b>{`10:4${index > 8 ? 0 : 2}:${String((119 - index * 3) % 60).padStart(2, "0")}`}</b>
            <b data-tone={rising ? "up" : "down"}>{value === "quantity" ? amount : `${rising ? "+" : "-"}${amount}`}</b>
          </div>
        );
      })}
    </>
  );
}

function ListPicture({ h, offset, head }: { readonly h: number; readonly offset: number; readonly head: string }) {
  return (
    <>
      <div className="wp-row wp-head"><span>종목</span><span>{head}</span></div>
      {Array.from({ length: Math.min(SAMPLE_STOCKS.length, Math.ceil(h / ROW_H)) }, (_, index) => {
        const { name, price, change } = SAMPLE_STOCKS[(index + offset) % SAMPLE_STOCKS.length]!;
        return <div key={name} className="wp-row"><b>{name}</b><b>{price}</b><b data-tone={toneOf(change)}>{change}</b></div>;
      })}
    </>
  );
}

function BalancePicture({ h, names, seed }: { readonly h: number; readonly names: readonly string[]; readonly seed: number }) {
  const random = sampleRandom(seed);
  return names.slice(0, Math.max(1, Math.floor((h - 10) / BAR_ROW_H))).map((name) => {
    const buying = random() > 0.48;
    return (
      <div key={name} className="wp-balance">
        <b>{name}</b>
        <span data-side={buying ? "buy" : "sell"}><i style={{ width: `${8 + random() * 40}%` }} /></span>
      </div>
    );
  });
}

function GridPicture() {
  const random = sampleRandom(57);
  return (
    <div className="wp-grid">
      {SAMPLE_STOCKS.slice(0, 9).map(({ name }) => (
        <div key={name}>
          <b>{name}</b>
          {Array.from({ length: 5 }, (_, index) => <i key={index} data-side={index < 2 ? "ask" : "bid"} style={{ width: `${20 + random() * 75}%` }} />)}
        </div>
      ))}
    </div>
  );
}

function OrderFormPicture() {
  return (
    <div className="wp-form">
      <p><b data-tone="up">매수</b><b>매도</b><b>정정</b></p>
      {[["종류", "지정가"], ["가격", "187,000"], ["수량", "10주"], ["금액", "1,870,000"]].map(([name, value]) => <div key={name}><span>{name}</span><b>{value}</b></div>)}
      <strong>매수 주문</strong>
    </div>
  );
}

function picture(kind: WindowKind, { w, h }: Size): ReactNode {
  switch (kind) {
    case "chart": return <CandlePicture w={w} h={h} />;
    case "index_intraday": return <LinePicture w={w} h={h} lines={[{ seed: 9, color: "var(--up)" }]} />;
    case "similar": return <LinePicture w={w} h={h} lines={[{ seed: 23, color: "var(--ind-1)" }, { seed: 29, color: "var(--ind-3)" }, { seed: 21, color: "var(--series-line)" }]} />;
    case "book": return <LadderPicture h={h} seed={71} />;
    case "order": return <LadderPicture h={h} seed={97} />;
    case "normal_order": return <OrderFormPicture />;
    case "trades": return <TapePicture h={h} value="quantity" />;
    case "program": return <TapePicture h={h} value="change" />;
    case "tape_matrix": return <GridPicture />;
    case "investors": return <BalancePicture h={h} names={SAMPLE_INVESTORS} seed={61} />;
    case "brokers": return <BalancePicture h={h} names={SAMPLE_BROKERS} seed={83} />;
    case "news": return SAMPLE_NEWS.map(({ title, at }) => <div key={title} className="wp-news"><b>{title}</b><b>{at}</b></div>);
    case "themes": return SAMPLE_THEMES.map(({ name, change }) => <div key={name} className="wp-row"><b>{name}</b><b data-tone={toneOf(change)}>{change}</b></div>);
    case "premarket": return <ListPicture h={h} offset={3} head="예상 체결" />;
    case "whale": return <ListPicture h={h} offset={1} head="순매수" />;
    case "ranking": return <ListPicture h={h} offset={4} head="등락률" />;
    case "screener": return <ListPicture h={h} offset={7} head="등락률" />;
    case "watchlist": return <ListPicture h={h} offset={0} head="등락률" />;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function WindowPicture({ kind, w, h, sample = false }: Size & { readonly kind: WindowKind; readonly sample?: boolean }) {
  const body = { w, h: Math.max(1, h - HEAD_H) };
  return (
    <span className="wp" data-kind={kind} data-sample={sample ? "" : undefined} style={{ width: w, height: h }} aria-hidden="true">
      <span className="wp-title"><strong>{WINDOW_KINDS[kind].name}</strong>{sample && <small>예시</small>}</span>
      <span className="wp-body">{picture(kind, body)}</span>
    </span>
  );
}

export function ScaledWindowPicture({ kind, w, h, k, sample }: Size & { readonly kind: WindowKind; readonly k: number; readonly sample?: boolean }) {
  return (
    <span className="wp-scaled" style={{ width: w * k, height: h * k }}>
      <span style={{ transform: `scale(${k})` }}><WindowPicture kind={kind} w={w} h={h} sample={sample} /></span>
    </span>
  );
}
