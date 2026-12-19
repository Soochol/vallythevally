import type { KiwoomTheme } from "../../api/generated/KiwoomTheme";
import { useMarketThemes } from "../../session/marketOverview";
import { useMarketSource } from "../../stores/kiwoomLink";
import { feedBrokerOf, useOverviewOn } from "../status/marketFeed";
import { EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MarketSection } from "./MarketSection";
import { MARKET_SECTIONS } from "./marketSections";
import { formatCount, signedRate, toneOf } from "./marketFormat";

const SECTION = MARKET_SECTIONS[4];
const THEMES_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-themes)" } as const;
const COLUMNS = 4;

function ThemeList({ themes, selectedCode, onPick }: { themes: readonly KiwoomTheme[]; selectedCode: string | null; onPick: (code: string) => void }) {
  if (themes.length === 0) return <EmptyNote>표시할 장중 테마가 없습니다</EmptyNote>;
  const ranked = themes.toSorted((a, b) => b.changeRate - a.changeRate);
  return (
    <ol className="mk-rank-grid" aria-label="장중 테마 목록" style={{ "--mk-rank-rows": Math.ceil(ranked.length / COLUMNS) } as React.CSSProperties}>
      {ranked.map((theme, index) => (
        <li key={theme.code}>
          <button type="button" className="mk-rank-row" data-code={theme.code} data-plain="" aria-pressed={selectedCode === theme.code} onClick={() => onPick(theme.code)}>
            <span className="mk-rank-no mk-num">{index + 1}</span>
            <span className="mk-rank-name">
              <b>{theme.name}</b>
              <small>{theme.leaders[0] ?? ""}</small>
            </span>
            <span className="mk-rank-value mk-num">
              <b data-tone={toneOf(theme.changeRate)}>{signedRate(theme.changeRate)}</b>
              <small>{formatCount(theme.stockCount)}종목</small>
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

export function ThemesSection({ selectedCode, onPick, enabled }: { selectedCode: string | null; onPick: (code: string) => void; enabled: boolean }) {
  const streaksOn = useOverviewOn("streaks");
  const kiwoomFeed = feedBrokerOf(useMarketSource()) !== "kis";
  const themesOn = streaksOn && kiwoomFeed;
  const query = useMarketThemes({ enabled: enabled && themesOn });
  return (
    <MarketSection section={SECTION}>
      {!themesOn ? (
        <FeedUnavailable />
      ) : (
        <Loaded query={query} label="장중 테마" skeleton={THEMES_SKELETON}>
          {(card) => <PartView part={card.themes}>{(themes) => <ThemeList themes={themes} selectedCode={selectedCode} onPick={onPick} />}</PartView>}
        </Loaded>
      )}
    </MarketSection>
  );
}
