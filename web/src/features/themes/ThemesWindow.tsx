import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { HeatmapBoardMember } from "../../api/generated/HeatmapBoardMember";
import type { HeatmapSource } from "../../api/generated/HeatmapSource";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePublicMode } from "../../api/serverMode";
import type { WindowId } from "../../layout/kinds";
import { assessDataAge } from "../../lib/dataAge";
import { direction, formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { heatmapBoardQuery } from "../../session/heatmapBoard";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useMarketDayState } from "../../stores/marketClosed";
import { useIsVisitor } from "../../stores/persist";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useVenue } from "../../stores/ui";
import { ChevronIcon } from "../../ui/icons";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { SymbolMark } from "../list/SymbolMark";
import { FeedConnectGate } from "../market-window/MarketWindowGate";
import { Segmented } from "../market-window/parts";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { dropPendingOpen, openResult } from "../screener/resultActions";
import { linkUserText } from "../status/linkText";
import { useServerTime } from "../status/useServerTime";
import { LiveStatus } from "../ui/LiveStatus";
import { WindowSummary, WindowToolbar } from "../ui/WindowRows";
import { WatchDayContext } from "../watch/dayContext";
import { useSymbolRowMenu } from "../watch/SymbolRowMenu";
import { useWatchDay } from "../watch/useWatchDay";
import { WindowHeadOr } from "../workspace/windowHeadSlot";
import { useWindowVisible } from "../workspace/windowVisibility";
import { MemberLine, ThemeLine } from "./ThemeLine";
import { type ThemeRow, themeRowsOf, type ThemeSort } from "./themeBoard";
import "./themes.css";

const SORT_OPTIONS = [
  { value: "rate", label: "등락률순" },
  { value: "traded", label: "거래대금순" },
] as const;

const NO_CODES: readonly SymbolCode[] = [];

function Figures({ rate, tradedMillionWon }: { readonly rate: number | null; readonly tradedMillionWon: number | undefined }) {
  return (
    <span className="thm-figures">
      <span data-tone={rate === null ? undefined : direction(rate)}>{rate === null ? "–" : formatPercent(rate)}</span>
      <small>{tradedMillionWon === undefined ? "–" : formatKrwCompact(tradedMillionWon, "short")}</small>
    </span>
  );
}

function ThemeMembers({ members, lined, windowId }: { readonly members: readonly HeatmapBoardMember[]; readonly lined: boolean; readonly windowId: WindowId }) {
  const queryClient = useQueryClient();
  const list = useRef<HTMLDivElement>(null);
  const { rowMenuOf, rowMenu } = useSymbolRowMenu(list);
  return (
    <div ref={list} className="thm-members">
      {members.map((member) => (
        <button
          key={member.symbol}
          type="button"
          className="thm-member"
          data-testid={`theme-member-${member.symbol}`}
          {...symbolDragProps({ code: member.symbol, name: member.name, sourceWindow: windowId })}
          {...rowMenuOf({ code: member.symbol, name: member.name })}
          onClick={() => void openResult(queryClient, member.symbol, windowId)}
        >
          <SymbolMark code={member.symbol} name={member.name} />
          <span className="thm-words">
            <b>{member.name}</b>
            <small>{formatPrice(member.price, false)}</small>
          </span>
          {lined && <MemberLine member={member} />}
          <Figures rate={member.changeRate} tradedMillionWon={member.tradedMillionWon} />
        </button>
      ))}
      {rowMenu}
    </div>
  );
}

interface ThemeGroupProps {
  readonly theme: ThemeRow;
  readonly open: boolean;
  readonly lined: boolean;
  readonly windowId: WindowId;
  onToggle(): void;
}

function ThemeGroup({ theme, open, lined, windowId, onToggle }: ThemeGroupProps) {
  return (
    <div className="thm-group">
      <button type="button" className="thm-row" data-testid={`theme-row-${theme.id}`} aria-expanded={open} onClick={onToggle}>
        <span className="thm-chevron"><ChevronIcon size={12} /></span>
        <span className="thm-words">
          <b>{theme.name}</b>
          <small>{theme.leaders}</small>
        </span>
        {lined && <ThemeLine members={theme.members} rate={theme.rate} />}
        <Figures rate={theme.rate} tradedMillionWon={theme.tradedMillionWon} />
      </button>
      {open && <ThemeMembers members={theme.members} lined={lined} windowId={windowId} />}
    </div>
  );
}

export function ThemesWindow({ id }: { id: WindowId }) {
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const windowVisible = useWindowVisible();
  const visitor = useIsVisitor();
  const venue = useVenue();
  const publicMode = usePublicMode();
  const [sort, setSort] = useState<ThemeSort>("rate");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const polling = connected && windowVisible && !stopped;
  const source: HeatmapSource = visitor ? "kiwoom" : "mine";
  const query = useQuery({
    ...heatmapBoardQuery(venue, "rate", publicMode, source),
    ...(!polling && { refetchInterval: false, refetchOnWindowFocus: false }),
    enabled: connected,
  });

  const now = useServerTime();
  const { openNow } = useMarketDayState(now);
  const asOf = query.data?.asOf ?? null;
  const failedRefresh = query.isError && query.data !== undefined;
  const noticeShown = failedRefresh || assessDataAge(asOf, now, "heatmapBoard", openNow).label !== null;

  useEffect(() => dropPendingOpen, []);

  const themes = useMemo(() => themeRowsOf(query.data?.themes ?? [], sort), [query.data, sort]);
  const lined = !visitor;
  const codes = useMemo(() => (lined ? themes.flatMap((theme) => theme.members.map((member) => member.symbol)) : NO_CODES), [themes, lined]);
  const day = useWatchDay(codes, lined && polling);

  return (
    <div className="thm-window" data-testid="themes-window" data-lined={lined || undefined}>
      <WindowToolbar
        className="thm-bar"
        trailing={
          connected ? (
            <WindowHeadOr windowId={id} slot="info"><LiveStatus
              fetchedAt={asOf}
              failure={query.isError ? "테마 목록을 받지 못했습니다" : null}
              loading={query.isFetching && query.data === undefined}
              live={polling}
              stopped={stopped}
              statusTestId="themes-live-status"
              quiet
              onToggle={() => setStopped((prev) => !prev)}
            /></WindowHeadOr>
          ) : undefined
        }
      >
        <Segmented<ThemeSort> label="테마 정렬" value={sort} options={SORT_OPTIONS} onChange={setSort} />
      </WindowToolbar>
      {noticeShown && (
        <WindowSummary className="thm-notice">
          {asOf !== null && <DataAgeNote recordedAt={asOf} cadence="heatmapBoard" />}
          {failedRefresh && <span className="thm-stale" role="status" data-testid="themes-stale">받지 못했습니다</span>}
        </WindowSummary>
      )}
      <div className="thm-body">
        {!connected ? (
          <FeedConnectGate message={linkUserText(link)} />
        ) : query.isPending ? (
          <Skeleton label="테마 리더보드를 불러오는 중" rows={8} />
        ) : query.isError && query.data === undefined ? (
          <ErrorState message="테마 목록을 불러오지 못했습니다" retry={() => void query.refetch()} />
        ) : themes.length === 0 ? (
          <EmptyState title={visitor ? "표시할 테마가 없습니다" : "히트맵에 테마를 만들면 여기에 보입니다"} />
        ) : (
          <WatchDayContext value={day}>
            {themes.map((theme) => (
              <ThemeGroup
                key={theme.id}
                theme={theme}
                open={expanded === theme.id}
                lined={lined}
                windowId={id}
                onToggle={() => setExpanded((current) => (current === theme.id ? null : theme.id))}
              />
            ))}
          </WatchDayContext>
        )}
      </div>
    </div>
  );
}
