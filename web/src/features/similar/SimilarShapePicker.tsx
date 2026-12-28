import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import type { Bar } from "../../api/generated/Bar";
import type { SimilarPattern } from "../../api/generated/SimilarPattern";
import type { WindowId } from "../../layout/kinds";
import { isPublicMode } from "../../api/serverMode";
import { isIndexCode } from "../../lib/symbol";
import { useAccountStore } from "../../stores/account";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore, type SearchSession } from "../../stores/similar";
import { caseKeyOf } from "../../stores/similarExplain";
import { CloseIcon } from "../../ui/icons";
import { PopSearchField } from "../overlay/PopoverFrame";
import { SettingsDrop } from "../overlay/SettingsDrop";
import { TextButton } from "../ui/WindowRows";
import { findTargetChartForSimilar } from "./linkedSimilar";
import { sortLibraryEntries, useSimilarLibraryStore, type LibraryPatternEntry } from "./libraryStore";
import { MiniCandles } from "./MiniCandles";
import { navigateToCase, navigateToRef } from "./navigate";
import { fetchRecentDailyBars, RECENT_BAR_COUNTS, runRecentBarsSearch } from "./recentBarsSearch";
import { shapeNameOf } from "./shapeName";
import "./similarLibrary.css";

const SEARCH_FIELD_FROM = 12;
const THUMB = { width: 64, height: 36 } as const;

export async function researchPatternToday(winId: WindowId, full: SimilarPattern): Promise<void> {
  await useSimilarStore.getState().searchByFeatures(
    winId,
    {
      code: full.ref.code,
      name: full.ref.name,
      start: full.ref.start,
      end: full.ref.end,
      market: full.ref.market,
      bars: full.ref.features,
      frame: full.ref.frame,
      previewBars: full.ref.bars,
      coreStartIndex: full.ref.coreStartIndex,
    },
    {
      filters: full.filters,
      libId: full.id,
      libName: full.name,
      newAfterDay: full.savedLastDay,
      savedBookmarks: full.bookmarks.map((b) => caseKeyOf(b.code, b.end)),
      savedSnapshot: full.snapshot,
    },
  );
  navigateToRef(winId);
}

async function openSavedShape(winId: WindowId, { id, source }: LibraryPatternEntry): Promise<void> {
  const showError = (text: string) => useSelectionStore.getState().showToast(text, { tone: "error" });
  try {
    const full = await useSimilarLibraryStore.getState().loadFull(id, source);
    if (!full) {
      showError("저장한 모양을 불러오지 못했습니다");
      return;
    }
    await researchPatternToday(winId, full);
    const entry = useSimilarStore.getState().windows[winId];
    if (entry?.status !== "error" || entry.retryAt !== null) return;
    useSimilarStore.getState().loadSavedPattern(winId, full);
    navigateToRef(winId);
  } catch (err) {
    showError(err instanceof Error ? err.message : "저장한 모양을 불러오지 못했습니다");
  }
}

async function moveLocalShapesToAccount(): Promise<void> {
  const { migrated, failed } = await useSimilarLibraryStore.getState().migrateLocalToAccount();
  const { showToast } = useSelectionStore.getState();
  if (migrated > 0 && failed === 0) showToast(`이 브라우저의 모양 ${migrated}개를 계정으로 옮겼습니다`);
  else if (migrated > 0) showToast(`${migrated}개를 옮겼고 ${failed}개는 옮기지 못했습니다`, { tone: "warning" });
  else if (failed > 0) showToast("모양을 계정으로 옮기지 못했습니다", { tone: "error" });
}

function resumeSearch(winId: WindowId, index: number): void {
  const restored = useSimilarStore.getState().restoreHistoryAt(winId, index);
  if (!restored) return;
  if (restored.cursorKey) navigateToCase(winId, restored.cursorKey);
  else navigateToRef(winId);
}

function useLinkedDailyBars(winId: WindowId): readonly Bar[] {
  const symbol = useLayoutStore(() => findTargetChartForSimilar(winId)?.symbol ?? null);
  const [loaded, setLoaded] = useState<{ readonly symbol: string; readonly bars: readonly Bar[] } | null>(null);
  useEffect(() => {
    if (symbol === null || isIndexCode(symbol)) return;
    const controller = new AbortController();
    fetchRecentDailyBars(symbol, controller.signal).then(
      (bars) => {
        if (!controller.signal.aborted) setLoaded({ symbol, bars });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [symbol]);
  return loaded !== null && loaded.symbol === symbol ? loaded.bars : [];
}

function matchesQuery({ summary }: LibraryPatternEntry, query: string): boolean {
  return [summary.name, summary.memo, summary.stockName ?? "", summary.code ?? "", ...summary.tags].join(" ").toLowerCase().includes(query);
}

interface ShapeTileProps {
  readonly name: string;
  readonly testId: string;
  readonly title?: string;
  readonly current?: boolean;
  readonly disabled?: boolean;
  readonly thumb: ReactNode;
  readonly onPick: () => void;
  readonly children?: ReactNode;
}

function ShapeTile({ name, testId, title, current, disabled, thumb, onPick, children }: ShapeTileProps) {
  return (
    <div className="sim-shape-tile">
      <button type="button" className="sim-shape-pick" data-testid={testId} title={title} aria-current={current ? "true" : undefined} disabled={disabled} onClick={onPick}>
        {thumb}
        <span>{name}</span>
      </button>
      {children}
    </div>
  );
}

function ShapeGroup({ label, testId, children }: { readonly label: string; readonly testId?: string; readonly children: ReactNode }) {
  return (
    <section className="sim-shape-group" aria-label={label} data-testid={testId}>
      <h3>{label}</h3>
      <div className="sim-shape-tiles">{children}</div>
    </section>
  );
}

interface ShapeChoicesProps {
  readonly winId: WindowId;
  readonly session: SearchSession | null;
  readonly history: readonly SearchSession[];
  readonly onPicked?: () => void;
}

export function ShapeChoices({ winId, session, history, onPicked }: ShapeChoicesProps) {
  const accountState = useAccountStore((s) => s.status?.state);
  const canSync = !isPublicMode() || accountState === "signed_in";
  const accountItems = useSimilarLibraryStore((s) => s.accountItems);
  const localItems = useSimilarLibraryStore((s) => s.localItems);
  const lastOpened = useSimilarLibraryStore((s) => s.lastOpened);
  const deletingKeys = useSimilarLibraryStore((s) => s.deletingKeys);
  const migrating = useSimilarLibraryStore((s) => s.migrating);
  const deleteWithUndo = useSimilarLibraryStore((s) => s.deleteWithUndo);
  const recentBars = useLinkedDailyBars(winId);
  const [query, setQuery] = useState("");

  const saved = useMemo(() => sortLibraryEntries([...accountItems, ...localItems], lastOpened), [accountItems, localItems, lastOpened]);
  const searchable = saved.length > SEARCH_FIELD_FROM;
  const needle = searchable ? query.trim().toLowerCase() : "";
  const found = needle === "" ? saved : saved.filter((entry) => matchesQuery(entry, needle));

  const pick = (search: () => void) => {
    search();
    onPicked?.();
  };

  return (
    <div className="sim-shapes">
      <ShapeGroup label="지금 차트">
        {RECENT_BAR_COUNTS.map((count) => (
          <ShapeTile
            key={count}
            name={`최근 ${count}봉`}
            testId={`similar-recent-${count}`}
            thumb={<MiniCandles miniBars={recentBars.slice(-count)} coreStartIndex={0} {...THUMB} />}
            onPick={() => pick(() => void runRecentBarsSearch(winId, count))}
          />
        ))}
      </ShapeGroup>

      {saved.length > 0 && (
        <ShapeGroup label="저장한 모양" testId="similar-library-list">
          {searchable && (
            <div className="sim-shape-search">
              <PopSearchField
                data-testid="similar-library-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="이름·메모·태그·종목 검색"
                aria-label="저장한 모양 검색"
              />
            </div>
          )}
          {found.map((entry) => {
            const { id, source, summary } = entry;
            const deleting = deletingKeys.includes(`${source}:${id}`);
            return (
              <ShapeTile
                key={`${source}:${id}`}
                name={summary.name}
                testId={`similar-lib-open-${id}`}
                title={[summary.name, summary.memo, summary.tags.map((tag) => `#${tag}`).join(" ")].filter((line) => line !== "").join("\n")}
                current={session?.libId === id}
                disabled={deleting}
                thumb={<MiniCandles bars={summary.bars} coreStartIndex={summary.coreStartIndex} {...THUMB} />}
                onPick={() => pick(() => void openSavedShape(winId, entry))}
              >
                <button
                  type="button"
                  className="sim-shape-delete"
                  data-testid={`similar-lib-delete-${id}`}
                  aria-label={`${summary.name} 삭제`}
                  title="삭제"
                  disabled={deleting}
                  onClick={() => void deleteWithUndo(id, source)}
                >
                  <CloseIcon size={12} />
                </button>
              </ShapeTile>
            );
          })}
          {found.length === 0 && <p className="sim-shape-none">맞는 모양이 없습니다</p>}
        </ShapeGroup>
      )}

      {canSync && localItems.length > 0 && (
        <div className="sim-shape-move" data-testid="similar-migrate-banner">
          <span>이 브라우저에만 있는 모양 {localItems.length}개</span>
          <TextButton data-testid="similar-migrate-btn" disabled={migrating} onClick={() => void moveLocalShapesToAccount()}>
            {migrating ? "옮기는 중" : "계정으로 옮기기"}
          </TextButton>
        </div>
      )}

      {history.length > 0 && (
        <ShapeGroup label="방금 찾은 모양" testId="similar-library-history">
          {history.map((past, index) => (
            <ShapeTile
              key={past.id}
              name={shapeNameOf(past)}
              testId={`similar-history-resume-${index}`}
              thumb={<MiniCandles bars={past.reference.bars} coreStartIndex={past.reference.coreStartIndex} {...THUMB} />}
              onPick={() => pick(() => resumeSearch(winId, index))}
            />
          ))}
        </ShapeGroup>
      )}
    </div>
  );
}

export function SimilarShapeDrop({ anchor, onClose, ...choices }: Omit<ShapeChoicesProps, "onPicked"> & {
  readonly anchor: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  return (
    <SettingsDrop anchor={anchor} label="찾을 모양" testId="similar-library-popover" onClose={onClose}>
      <ShapeChoices {...choices} onPicked={onClose} />
    </SettingsDrop>
  );
}
