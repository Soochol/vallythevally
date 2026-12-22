import type { ReactNode } from "react";

const FEATURES = [
  { id: "chart", title: "차트", text: "지표와 그리기 도구를 얹어 흐름을 봅니다." },
  { id: "book", title: "호가", text: "호가와 체결이 실시간으로 바뀝니다." },
  { id: "watch", title: "관심종목", text: "종목을 묶어 두고 시세를 한눈에 봅니다." },
  { id: "screener", title: "스크리너", text: "조건을 걸어 맞는 종목을 골라냅니다." },
] as const;

const CLOSES = [52, 47, 55, 61, 57, 64, 59, 67, 71, 65, 73, 78, 72, 80] as const;
const CANDLE_STEP = 10;
const CANDLE_BODY = 6;
const ASK_BARS = [34, 52, 28, 61, 44] as const;
const BID_BARS = [58, 73, 39, 49, 31] as const;
const WATCH_ROWS = [
  { name: 46, tone: "up" },
  { name: 38, tone: "down" },
  { name: 52, tone: "up" },
  { name: 30, tone: "up" },
  { name: 42, tone: "down" },
] as const;
const SCREENER_ROWS = [62, 48, 55, 40] as const;

const CHART_FLOOR = 40;
const CHART_SCALE = 2;
const yOf = (value: number) => 100 - (value - CHART_FLOOR) * CHART_SCALE;
const AVERAGE_POINTS = CLOSES.map((_, index) => {
  const window = CLOSES.slice(Math.max(0, index - 3), index + 1);
  const mean = window.reduce((sum, value) => sum + value, 0) / window.length;
  return `${index * CANDLE_STEP + CANDLE_STEP / 2},${yOf(mean)}`;
}).join(" ");

function ChartArt() {
  return (
    <svg className="home-ws-svg" viewBox="0 0 140 100" preserveAspectRatio="none">
      {CLOSES.map((close, index) => {
        const open = index === 0 ? close - 4 : CLOSES[index - 1]!;
        const high = Math.max(open, close) + 4;
        const low = Math.min(open, close) - 4;
        const x = index * CANDLE_STEP + CANDLE_STEP / 2;
        const tone = close >= open ? "up" : "down";
        return (
          <g key={index} data-tone={tone} className="home-ws-candle">
            <line x1={x} x2={x} y1={yOf(high)} y2={yOf(low)} stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <rect
              x={x - CANDLE_BODY / 2}
              y={yOf(Math.max(open, close))}
              width={CANDLE_BODY}
              height={Math.max(1, Math.abs(close - open) * CHART_SCALE)}
              fill="currentColor"
            />
          </g>
        );
      })}
      <polyline className="home-ws-average" points={AVERAGE_POINTS} fill="none" strokeWidth={1} />
    </svg>
  );
}

function BookArt() {
  const rows = [...ASK_BARS.map((width) => ({ width, tone: "down" as const })), ...BID_BARS.map((width) => ({ width, tone: "up" as const }))];
  return (
    <svg className="home-ws-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
      {rows.map((row, index) => (
        <g key={index}>
          <rect className="home-ws-line" x={2} y={index * 10 + 3} width={22} height={4} rx={1} />
          <rect
            data-tone={row.tone}
            className="home-ws-bar"
            x={row.tone === "down" ? 98 - row.width * 0.7 : 30}
            y={index * 10 + 2}
            width={row.width * 0.7}
            height={6}
            rx={1}
            fill="currentColor"
          />
        </g>
      ))}
    </svg>
  );
}

function WatchArt() {
  return (
    <svg className="home-ws-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
      {WATCH_ROWS.map((row, index) => (
        <g key={index}>
          <rect className="home-ws-line" x={4} y={index * 20 + 7} width={row.name} height={6} rx={2} />
          <rect data-tone={row.tone} x={76} y={index * 20 + 7} width={20} height={6} rx={2} fill="currentColor" />
        </g>
      ))}
    </svg>
  );
}

function ScreenerArt() {
  return (
    <svg className="home-ws-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
      <rect className="home-ws-head" x={0} y={0} width={100} height={16} rx={2} />
      {SCREENER_ROWS.map((width, index) => (
        <g key={index}>
          <rect className="home-ws-line" x={4} y={index * 20 + 26} width={width * 0.6} height={6} rx={2} />
          <rect className="home-ws-line" x={70} y={index * 20 + 26} width={26} height={6} rx={2} />
        </g>
      ))}
    </svg>
  );
}

function Pane({ area, label, children }: { readonly area: string; readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="home-ws-pane" data-area={area}>
      <span className="home-ws-pane-label">{label}</span>
      {children}
    </div>
  );
}

export function HomeWorkspaceShowcase() {
  return (
    <section className="home-section" data-home-section="workspace" aria-label="작업 영역">
      <div className="home-section-head">
        <h2 className="home-section-title">작업 영역</h2>
        <p className="home-section-sub">차트·호가·관심종목·스크리너를 한 화면에 놓고 씁니다.</p>
      </div>
      <div className="home-ws">
        <div className="home-ws-art" role="img" aria-label="차트·호가·관심종목·스크리너를 한 화면에 놓은 작업 영역 그림">
          <Pane area="chart" label="차트">
            <ChartArt />
          </Pane>
          <Pane area="book" label="호가">
            <BookArt />
          </Pane>
          <Pane area="watch" label="관심종목">
            <WatchArt />
          </Pane>
          <Pane area="screener" label="스크리너">
            <ScreenerArt />
          </Pane>
        </div>
        <ul className="home-ws-features">
          {FEATURES.map((feature) => (
            <li key={feature.id} className="home-ws-feature" data-home-feature={feature.id}>
              <strong>{feature.title}</strong>
              <span>{feature.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
