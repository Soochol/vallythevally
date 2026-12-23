import { Segmented } from "../ui/Segmented";
import {
  clamp,
  DOW_KO,
  dayOfWeek,
  dayShortLabel,
  formatHoldDuration,
  formatMinutes,
  formatPct,
  formatWon,
  toneClass,
  tradePnl,
} from "./journalEngine";
import { SymbolMark } from "../list/SymbolMark";
import { STYLE_SHORT, type JournalQuickFilter, type JournalSort, type JournalSymbolGroup, type JournalTrade } from "./journalTypes";

interface Props {
  readonly groups: readonly JournalSymbolGroup[];
  readonly count: number;
  readonly sort: JournalSort;
  readonly quick: JournalQuickFilter;
  readonly quickCount: (quick: JournalQuickFilter) => number;
  readonly activeKey: string | null;
  readonly showDayHeaders: boolean;
  readonly singleDay: boolean;
  readonly afterCost: boolean;
  readonly glyphCap: number;
  readonly filtered: boolean;
  readonly syncing: boolean;
  readonly demoOffered: boolean;
  readonly reviewed: (trade: JournalTrade) => boolean;
  readonly onSort: (sort: JournalSort) => void;
  readonly onQuick: (quick: JournalQuickFilter) => void;
  readonly onSelect: (group: JournalSymbolGroup) => void;
  readonly onClear: () => void;
  readonly onDemo: () => void;
}

const QUICK_LABELS: readonly (readonly [JournalQuickFilter, string])[] = [
  ["all", "전체"],
  ["intraday", "당일"],
  ["swing", "스윙"],
  ["scaled", "분할"],
  ["unreviewed", "복기 안 함"],
];

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

const GLYPH_WIDTH = 104;
const GLYPH_HALF = 46;

function TradeGlyph({ trade, cap }: { trade: JournalTrade; cap: number }) {
  const x = (value: number) => (GLYPH_WIDTH / 2 + clamp(value, -cap, cap) * (GLYPH_HALF / cap)).toFixed(1);
  const tone = trade.exitRet > 0 ? "up" : trade.exitRet < 0 ? "dn" : "flat";
  return (
    <svg width={GLYPH_WIDTH} height="20" aria-hidden="true">
      {trade.afterBuy !== null && <line className="jrn-g-line" x1={x(trade.afterBuy.low)} x2={x(trade.afterBuy.high)} y1="10" y2="10" />}
      <line className="jrn-g-tick" x1={GLYPH_WIDTH / 2} x2={GLYPH_WIDTH / 2} y1="4" y2="16" />
      <line className={`jrn-g-run jrn-s-${tone}`} x1={GLYPH_WIDTH / 2} x2={x(trade.exitRet)} y1="10" y2="10" />
      <circle className={`jrn-f-${tone}`} cx={x(trade.exitRet)} cy="10" r="3.5" />
    </svg>
  );
}

export function TradeList({
  groups,
  count,
  sort,
  quick,
  quickCount,
  activeKey,
  showDayHeaders,
  singleDay,
  afterCost,
  glyphCap,
  filtered,
  syncing,
  demoOffered,
  reviewed,
  onSort,
  onQuick,
  onSelect,
  onClear,
  onDemo,
}: Props) {
  const daySums = new Map<string, number>();
  if (showDayHeaders) for (const group of groups) daySums.set(group.day, (daySums.get(group.day) ?? 0) + group.net);
  return (
    <aside className="jrn-list-col">
      <div className="jrn-list-top">
        <span className="jrn-list-count page-section-title" data-testid="journal-list-count">{`거래 ${count}건`}</span>
        <Segmented
          label="정렬"
          mode="pressed"
          size="sm"
          value={sort}
          options={[
            { value: "time", label: "시간" },
            { value: "pnl", label: "손익" },
            { value: "ret", label: "수익률" },
          ]}
          onChange={onSort}
        />
      </div>
      <div className="jrn-quick-links" role="group" aria-label="거래 형태 빠른 거르기">
        {QUICK_LABELS.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={quick === value} onClick={() => onQuick(value)}>
            {label} <span className="jrn-quick-n">{quickCount(value)}</span>
          </button>
        ))}
      </div>
      <div className="jrn-list-key" aria-hidden="true">
        <span>종목</span>
        <span>산 뒤 5분 최저·최고, 판 값</span>
        <span>손익</span>
      </div>

      <div className="jrn-rows" role="listbox" aria-label="라운드트립 거래 목록">
        {groups.length === 0 ? (
          <div className="jrn-empty" data-testid="journal-empty-state">
            <p>
              {syncing
                ? "체결 내역을 불러오는 중입니다"
                : quick === "unreviewed"
                  ? "이 기간의 매매는 모두 복기했습니다"
                  : filtered
                    ? "조건에 맞는 거래가 없습니다"
                    : "청산한 거래가 없습니다"}
            </p>
            <div className="jrn-empty-actions">
              {filtered ? (
                <button type="button" className="jrn-route-btn" onClick={onClear}>
                  조건 지우기
                </button>
              ) : (
                demoOffered && (
                  <button type="button" className="jrn-route-btn jrn-route-primary" data-testid="journal-enable-demo" onClick={onDemo}>
                    예시 데이터 체험
                  </button>
                )
              )}
            </div>
          </div>
        ) : (
          groups.map((g, idx) => {
            const showGroup = showDayHeaders && g.day !== groups[idx - 1]?.day;
            const dayVal = daySums.get(g.day) ?? 0;
            const isMulti = g.trades.length > 1;
            const single = g.trades[0]!;
            const [, m, d] = g.day.split("-").map(Number);
            const badge = isMulti
              ? [g.hasNxt ? "NXT" : "", g.hasSwing ? "스윙" : ""].filter(Boolean).join(" · ")
              : [single.venue === "nxt" ? "NXT" : "", single.swing ? "스윙" : "", single.styleIdx !== 0 ? STYLE_SHORT[single.styleIdx] : ""]
                  .filter(Boolean)
                  .join(" · ");
            const prefixDay = showDayHeaders || singleDay ? "" : `${dayShortLabel(g.day)} `;
            const when = isMulti
              ? `${prefixDay}${formatMinutes(g.earliestEntryMin)}–${formatMinutes(g.latestExitMin)}`
              : single.swing
                ? `${dayShortLabel(single.entryDay)}→${dayShortLabel(single.exitDay)}`
                : `${prefixDay}${formatMinutes(single.entryMin)}–${formatMinutes(single.exitMin)}`;
            const unreviewed = g.trades.some((trade) => !reviewed(trade));
            return (
              <div key={g.key}>
                {showGroup && (
                  <div className="jrn-grp">
                    <span>{`${m}월 ${d}일 ${DOW_KO[dayOfWeek(g.day)]}`}</span>
                    <span className={toned(dayVal)}>{`${formatWon(dayVal)}원`}</span>
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  className="jrn-row"
                  aria-selected={activeKey === g.key}
                  data-testid={`journal-trade-row-${g.code}`}
                  data-group-key={g.key}
                  data-group-count={g.trades.length}
                  data-unreviewed={unreviewed ? "" : undefined}
                  onClick={() => onSelect(g)}
                >
                  <span className="jrn-r-mark">
                    {unreviewed ? <span className="jrn-r-todo" role="img" aria-label="복기 안 함" /> : <span />}
                    <SymbolMark code={g.code} name={g.name} size="result" />
                  </span>
                  <span className="jrn-r-title">
                    <span className="jrn-r-name" title={g.name}>{g.name}</span>
                    {isMulti && <span className="ui-badge jrn-cnt-pill" data-tone="accent">{`${g.trades.length}건`}</span>}
                    {badge !== "" && <span className="jrn-r-badge">{badge}</span>}
                  </span>
                  <span className="jrn-r-glyph">
                    {isMulti ? (
                      <span className="jrn-wl-dots" aria-hidden="true">
                        {g.trades.map((t) => {
                          const tp = tradePnl(t, afterCost);
                          return <span key={t.id} className={`jrn-wl-dot jrn-wl-dot-${tp > 0 ? "up" : tp < 0 ? "dn" : "flat"}`} />;
                        })}
                      </span>
                    ) : (
                      <TradeGlyph trade={single} cap={glyphCap} />
                    )}
                  </span>
                  <span className={`jrn-r-pnl ${toned(g.net)}`}>{formatWon(g.net)}</span>
                  <span className="jrn-r-meta">
                    <span>{when}</span>
                    <span>{isMulti ? `${g.wins}승 ${g.losses}패` : formatHoldDuration(single)}</span>
                  </span>
                  <span className={`jrn-r-ret ${toned(g.retPct)}`}>{formatPct(g.retPct)}</span>
                </button>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
