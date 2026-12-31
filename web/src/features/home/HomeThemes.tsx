import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePublicMode } from "../../api/serverMode";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import { leadingSectorsQuery } from "../../session/leadingSectors";
import { newsReasonListQuery } from "../../session/moveReasons";
import { useAccountStore } from "../../stores/account";
import { useVenue } from "../../stores/ui";
import { signedRate, readableThemeName, toneOf } from "../market-page/marketFormat";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useWatchDay } from "../watch/useWatchDay";
import { buildHomeThemeRows, type ThemeDirection } from "./homeModel";
import type { HomeStock } from "./homeStocks";
import { EXTENDED_CLOSE_MINUTE, REGULAR_CLOSE_MINUTE } from "./storyLine";
import { StoryIndex, type StoryIndexItem } from "./StoryIndex";
import { ThemeStage } from "./ThemeStage";
import { buildThemeAgenda, type ThemeAgenda, type ThemeStory } from "./themeStories";
import type { HomeThemeBoard } from "./useHomeThemeBoard";
import { useSeen } from "./useSeen";
import "./homeThemes.css";

const SECTION = sectionOf("themes");
const LOADING_ROWS = 6;
const NO_CODES: readonly SymbolCode[] = [];
const NO_REASONS: readonly MoveReasonListEntry[] = [];

function useNewsReasons(direction: ThemeDirection, enabled: boolean) {
  const { data, isPending } = useQuery({ ...newsReasonListQuery(direction), enabled });
  return { items: enabled ? (data?.items ?? NO_REASONS) : NO_REASONS, waiting: enabled && isPending };
}

function indexItemOf(story: ThemeStory): StoryIndexItem {
  const lead = story.stocks[0]?.name ?? "";
  const others = story.stocks.length > 1 ? `${lead} 외 ${story.stocks.length - 1}` : lead;
  return {
    id: story.id,
    title: story.name ?? story.reason ?? "",
    note: story.name === null ? others : (story.reason ?? others),
    value: signedRate(story.rate),
    tone: toneOf(story.rate),
  };
}

function ThemeStories({ agenda, linesShown }: { readonly agenda: ThemeAgenda; readonly linesShown: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const stories = useMemo(() => agenda.groups.flatMap((group) => group.stories), [agenda]);
  const story = stories.find(({ id }) => id === chosenId) ?? stories[0]!;
  const codes = useMemo(() => (linesShown ? stories.flatMap((each) => each.stocks.map((stock) => stock.code)) : NO_CODES), [stories, linesShown]);
  const day = useWatchDay(codes, linesShown);
  const closeMinute = useVenue() === "krx" ? REGULAR_CLOSE_MINUTE : EXTENDED_CLOSE_MINUTE;

  const groups = useMemo(() => agenda.groups.map((group) => ({ title: group.title, items: group.stories.map(indexItemOf) })), [agenda]);

  return (
    <>
      <div className="home-stories">
        <div ref={stage} className="home-story-stage">
          <ThemeStage key={story.id} story={story} day={day} closeMinute={closeMinute} />
        </div>
        <StoryIndex label="테마 목차" groups={groups} chosenId={story.id} stage={stage} onChoose={setChosenId} />
      </div>
      {agenda.rest.length > 0 && (
        <p className="home-story-rest">
          <span>{agenda.restTitle}</span>
          {agenda.rest.map((theme) => (
            <span key={theme.id} data-home-rest={theme.id}>
              {readableThemeName(theme.name)}
              <b className="num" data-tone={toneOf(theme.rate)}>
                {signedRate(theme.rate)}
              </b>
            </span>
          ))}
        </p>
      )}
    </>
  );
}

export function HomeThemes({
  board,
  stocks,
  signedIn,
}: {
  readonly board: HomeThemeBoard;
  readonly stocks: ReadonlyMap<SymbolCode, HomeStock>;
  readonly signedIn: boolean;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const { seen } = useSeen(sectionRef);
  const venue = useVenue();
  const publicMode = usePublicMode();
  const accountPending = useAccountStore((s) => s.status === null);
  const reasonsShown = signedIn && !(publicMode && accountPending);
  const leading = useQuery({ ...leadingSectorsQuery(venue, publicMode), enabled: seen });
  const up = useNewsReasons("up", reasonsShown && seen);
  const down = useNewsReasons("down", reasonsShown && seen);
  const themes = board.data?.themes;
  const agenda = useMemo(
    () =>
      buildThemeAgenda({
        leading: leading.data,
        upReasons: up.items,
        downReasons: down.items,
        rising: buildHomeThemeRows(themes ?? [], stocks, "up"),
        falling: buildHomeThemeRows(themes ?? [], stocks, "down"),
      }),
    [leading.data, up.items, down.items, themes, stocks],
  );
  const waiting = themes === undefined || !seen || leading.isPending || up.waiting || down.waiting;

  const body = (() => {
    if (themes === undefined && board.isError) {
      return <ErrorState message="테마를 받지 못했습니다" retry={() => void board.refetch()} />;
    }
    if (waiting) return <Skeleton label="테마를 불러오는 중" shape="row" rows={LOADING_ROWS} />;
    if (agenda.groups.length > 0) return <ThemeStories agenda={agenda} linesShown={reasonsShown && seen} />;
    return <EmptyState kind="none" title={themes.length === 0 ? "표시할 테마가 없습니다" : "오르거나 내린 테마가 없습니다"} />;
  })();

  return (
    <MarketSection section={SECTION} sectionRef={sectionRef}>
      {body}
    </MarketSection>
  );
}
