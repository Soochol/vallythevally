import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { heatmapBoardQuery } from "../../api/heatmapBoard";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfos } from "../../api/queries";
import { formatKstClockSeconds } from "../../chart/time";
import { quoteBook } from "../../stores/realtime";
import { useVenue } from "../../stores/ui";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { ErrorState } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { Notice } from "../ui/Notice";
import { boardRows, hasTradedValue } from "./arrange";
import { FirstUseEmpty } from "./HeatmapEmpty";
import { HeatmapGroup } from "./HeatmapGroup";
import { HeatmapList } from "./HeatmapList";
import { HeatmapToolbar } from "./HeatmapToolbar";
import { filterThemeRows, normalizeSearchQuery } from "./search";
import { parseSettings, withSettings, type HeatmapSettings } from "./settings";
import { type ThemeChoice } from "./themeQuickEdit";
import { type SaveIndicatorState, useHeatmapInlineEdit } from "./useHeatmapInlineEdit";
import "./heatmapPage.css";

export interface HeatmapSection {
  key: string;
  title: string;
  symbols: readonly SymbolCode[];
  theme: HeatmapBoardTheme;
}

export function heatmapSections(themes: readonly HeatmapBoardTheme[]): HeatmapSection[] {
  return themes.map((theme) => ({ key: theme.id, title: theme.name, symbols: [...theme.members.map((m) => m.symbol), ...theme.missing], theme }));
}

const FRESHNESS_POLL_MS = 1000;

function freshestTime(asOf: number | null, codes: readonly SymbolCode[]): number | null {
  const times = [...(asOf === null ? [] : [asOf]), ...codes.flatMap((code) => quoteBook.get(code).quote?.t ?? [])];
  return times.length === 0 ? null : Math.max(...times);
}

function useFreshestTime(asOf: number | null, codes: readonly SymbolCode[]): number | null {
  const [latest, setLatest] = useState<number | null>(() => freshestTime(asOf, codes));
  useEffect(() => {
    const read = () => setLatest(freshestTime(asOf, codes));
    read();
    const timer = window.setInterval(read, FRESHNESS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [asOf, codes]);
  return latest;
}

function HeatmapSkeleton() {
  return (
    <div className="hm-list-groups hm-skeleton" role="status" aria-label="보드를 불러오는 중">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="hm-list-group hm-skeleton-group" aria-hidden="true">
          <span className="hm-skeleton-head" />
          <div className="hm-skeleton-rows">
            {[0, 1, 2, 3].map((row) => (
              <span key={row} className="hm-skeleton-row" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function SaveBadge({ state }: { state: SaveIndicatorState }) {
  if (state === "idle") return null;
  const label = state === "saving" ? "자동 저장 중…" : state === "saved" ? "자동 저장됨" : "저장 실패";
  return (
    <span className="hm-save-status" data-state={state} role="status">
      <i className="hm-save-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function HeatmapPage() {
  const [params, setParams] = useSearchParams();
  const settings = useMemo(() => parseSettings(params), [params]);
  const change = useCallback((next: HeatmapSettings) => setParams((current) => withSettings(current, next), { replace: true }), [setParams]);
  const venue = useVenue();
  const [query, setQuery] = useState("");
  const board = useQuery(heatmapBoardQuery(venue, settings.order));
  const rawBoard = board.data;

  const baseNames = useMemo(() => {
    const names = new Map<SymbolCode, string>();
    for (const theme of rawBoard?.themes ?? []) {
      for (const member of theme.members) names.set(member.symbol, member.name);
    }
    return names;
  }, [rawBoard]);

  const { displayBoard, extraNames, actions } = useHeatmapInlineEdit(rawBoard, settings, change, baseNames);
  const sections = useMemo(() => heatmapSections(displayBoard?.themes ?? []), [displayBoard]);
  const choices = useMemo((): ThemeChoice[] => sections.map((section) => ({ id: section.key, name: section.title, symbols: section.symbols })), [sections]);
  const codes = useMemo(() => [...new Set(sections.flatMap((section) => section.symbols))], [sections]);
  useEffect(() => (codes.length > 0 ? quoteBook.lease(codes) : undefined), [codes]);
  const infos = useSymbolInfos(codes);
  const nameOf = useMemo(() => {
    const names = new Map(infos.map((info) => [info.code, info.name] as const));
    for (const [code, name] of extraNames) names.set(code, name);
    for (const section of sections) for (const member of section.theme.members) names.set(member.symbol, member.name);
    return names;
  }, [infos, extraNames, sections]);

  const settled = displayBoard !== undefined;
  const tradedKnown = useMemo(() => hasTradedValue(sections.flatMap((section) => boardRows(section.theme, nameOf))), [sections, nameOf]);
  const needle = normalizeSearchQuery(query);
  const searchMatchCount = useMemo(() => {
    if (!needle) return null;
    let total = 0;
    for (const section of sections) {
      total += filterThemeRows(section.title, boardRows(section.theme, nameOf), needle).length;
    }
    return total;
  }, [sections, nameOf, needle]);

  const latest = useFreshestTime(displayBoard?.asOf ?? null, codes);
  const failed = board.isError;
  const lastText = latest === null ? "—" : formatKstClockSeconds(latest);
  const freshness = failed ? `받지 못함 · 마지막 ${lastText}` : latest === null ? "시세를 기다리는 중" : `시세 ${lastText} 기준 · 자리는 30초마다 바꿈`;
  const retry = () => void board.refetch();
  const cause = board.error instanceof ApiRequestError ? board.error.message : "서버에 닿지 못했습니다";
  const noThemes = settled && sections.length === 0;

  const body = !settled ? (
    failed ? (
      <ErrorState message="히트맵 보드를 받지 못했습니다" retry={retry}>
        <p className="hm-error-cause">{cause}</p>
        <p className="hm-error-cause">30초마다 자동으로 다시 받습니다</p>
      </ErrorState>
    ) : (
      <HeatmapSkeleton />
    )
  ) : noThemes ? (
    <FirstUseEmpty onCreate={actions.create} onImport={actions.importFromWatchlist} />
  ) : settings.view === "list" ? (
    <HeatmapList sections={sections} settings={settings} names={nameOf} themes={choices} query={query} edit={actions} />
  ) : (
    <div className="hm-groups">
      {sections.map((section) => (
        <HeatmapGroup key={section.key} section={section} settings={settings} names={nameOf} themes={choices} query={query} />
      ))}
    </div>
  );

  return (
    <PageFrame
      title="히트맵"
      fresh={{ receivedAt: latest, failed }}
      freshness={
        <>
          {freshness}
          {displayBoard && <DataAgeNote recordedAt={displayBoard.asOf} cadence="heatmapBoard" />}
          <SaveBadge state={actions.saveState} />
        </>
      }
    >
      {!noThemes && (
        <HeatmapToolbar
          settings={settings}
          onChange={change}
          tradedKnown={!settled || tradedKnown}
          themeCount={sections.length}
          query={query}
          searchMatchCount={searchMatchCount}
          onQueryChange={setQuery}
          onCreateTheme={actions.create}
          onImportWatchlist={actions.importFromWatchlist}
        />
      )}
      {settled && failed && <Notice tone="warning" action={{ label: "다시 시도", onClick: retry }}>{cause} · 마지막으로 받은 보드를 흐리게 보이고 있습니다. 자동으로 다시 받습니다.</Notice>}
      <div className="hm-body" data-stale={settled && failed ? "" : undefined}>{body}</div>
    </PageFrame>
  );
}
