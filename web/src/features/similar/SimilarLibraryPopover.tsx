import { useEffect, useMemo, useState, type RefObject } from "react";
import type { SimilarPattern } from "../../api/generated/SimilarPattern";
import type { WindowId } from "../../layout/kinds";
import { isPublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore, visibleMatchesOf, type SearchSession } from "../../stores/similar";
import { Popover } from "../overlay/Popover";
import { caseKeyOf, filtersSummaryText, formatShortDate } from "../../stores/similarExplain";
import {
  sortLibraryEntries,
  useSimilarLibraryStore,
  type LibraryPatternEntry,
} from "./libraryStore";
import { MiniCandles } from "./MiniCandles";
import { navigateToCase, navigateToRef } from "./navigate";
import "./similar.css";
import "./similarLibrary.css";

interface SimilarLibraryPopoverProps {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  winId: WindowId;
  session: SearchSession | null;
  history: readonly SearchSession[];
  onClose: () => void;
  onOpenSave: () => void;
}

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

export function SimilarLibraryPopover({
  open,
  anchorRef,
  winId,
  session,
  history,
  onClose,
  onOpenSave,
}: SimilarLibraryPopoverProps) {
  const accountState = useAccountStore((s) => s.status?.state);
  const canSync = !isPublicMode() || accountState === "signed_in";
  const accountItems = useSimilarLibraryStore((s) => s.accountItems);
  const localItems = useSimilarLibraryStore((s) => s.localItems);
  const lastOpened = useSimilarLibraryStore((s) => s.lastOpened);
  const deletingKeys = useSimilarLibraryStore((s) => s.deletingKeys);
  const loading = useSimilarLibraryStore((s) => s.loading);
  const migrating = useSimilarLibraryStore((s) => s.migrating);
  const loadFull = useSimilarLibraryStore((s) => s.loadFull);
  const deleteWithUndo = useSimilarLibraryStore((s) => s.deleteWithUndo);
  const migrateLocalToAccount = useSimilarLibraryStore((s) => s.migrateLocalToAccount);

  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const allEntries = useMemo(
    () => sortLibraryEntries([...accountItems, ...localItems], lastOpened),
    [accountItems, localItems, lastOpened],
  );

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of allEntries) {
      for (const tag of entry.summary.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }, [allEntries]);

  useEffect(() => {
    if (activeTag !== null && !allTags.includes(activeTag)) {
      setActiveTag(null);
    }
  }, [activeTag, allTags]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveTag(null);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allEntries.filter((entry) => {
      if (activeTag && !entry.summary.tags.includes(activeTag)) return false;
      if (!q) return true;
      const hay = [
        entry.summary.name,
        entry.summary.memo,
        entry.summary.stockName ?? "",
        entry.summary.code ?? "",
        ...entry.summary.tags,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [allEntries, query, activeTag]);

  if (!open) return null;

  const handleLoadSnapshot = async (entry: LibraryPatternEntry) => {
    setBusyId(entry.id);
    try {
      const full = await loadFull(entry.id, entry.source);
      if (!full) {
        useSelectionStore.getState().showToast("저장된 패턴을 불러오지 못했습니다", { tone: "error" });
        return;
      }
      useSimilarStore.getState().loadSavedPattern(winId, full);
      navigateToRef(winId);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "저장된 패턴을 불러오지 못했습니다";
      useSelectionStore.getState().showToast(msg, { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleResearchToday = async (entry: LibraryPatternEntry) => {
    setBusyId(entry.id);
    try {
      const full = await loadFull(entry.id, entry.source);
      if (!full) {
        useSelectionStore.getState().showToast("저장된 패턴을 불러오지 못했습니다", { tone: "error" });
        return;
      }
      await researchPatternToday(winId, full);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "다시 찾기에 실패했습니다";
      useSelectionStore.getState().showToast(msg, { tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleMigrate = async () => {
    const result = await migrateLocalToAccount();
    if (result.migrated > 0 && result.failed === 0) {
      useSelectionStore.getState().showToast(`이 브라우저의 패턴 ${result.migrated}개를 계정으로 옮겼어요`);
    } else if (result.migrated > 0) {
      useSelectionStore.getState().showToast(
        `${result.migrated}개 옮겼고 ${result.failed}개는 실패했어요`,
        { tone: "warning" },
      );
    } else if (result.failed > 0) {
      useSelectionStore.getState().showToast("패턴을 계정으로 옮기지 못했습니다", { tone: "error" });
    }
  };

  const handleRestoreHistory = (idx: number) => {
    const restored = useSimilarStore.getState().restoreHistoryAt(winId, idx);
    if (restored) {
      if (restored.cursorKey) navigateToCase(winId, restored.cursorKey);
      else navigateToRef(winId);
    }
    onClose();
  };

  const recentHistory = history.slice(0, 3);

  return (
    <Popover
      anchor={anchorRef}
      placement="bottom"
      solid
      onClose={onClose}
      className="sim-lib-popover"
      data-testid="similar-library-popover"
      role="dialog"
      aria-label="저장된 패턴"
    >
      {canSync && localItems.length > 0 && (
        <div className="sim-migrate-banner" data-testid="similar-migrate-banner">
          <span>이 브라우저의 패턴 {localItems.length}개를 계정으로 옮기기</span>
          <button
            type="button"
            className="sim-banner-btn"
            data-testid="similar-migrate-btn"
            disabled={migrating}
            onClick={() => void handleMigrate()}
          >
            {migrating ? "옮기는 중..." : "옮기기"}
          </button>
        </div>
      )}

      <div className="sim-lib-head">
        <input
          type="search"
          className="sim-input sim-lib-search"
          data-testid="similar-library-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="이름·메모·태그·종목 검색"
          aria-label="저장된 패턴 검색"
        />
        {session && (
          <button
            type="button"
            className="sim-btn-primary"
            data-testid="similar-lib-save-current"
            onClick={() => {
              onClose();
              onOpenSave();
            }}
          >
            지금 패턴 저장
          </button>
        )}
      </div>

      {allTags.length > 0 && (
        <div className="sim-lib-tags">
          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className="sim-lib-tag-btn"
              aria-pressed={activeTag === tag}
              onClick={() => setActiveTag((prev) => (prev === tag ? null : tag))}
            >
              #{tag}
            </button>
          ))}
        </div>
      )}

      <div className="sim-lib-list" data-testid="similar-library-list">
        {loading && allEntries.length === 0 ? (
          <div className="sim-lib-empty">저장된 패턴을 불러오는 중...</div>
        ) : filtered.length === 0 ? (
          <div className="sim-lib-empty">
            {allEntries.length === 0
              ? "저장된 패턴이 없어요. 마음에 드는 기준 패턴을 저장해 두세요."
              : "조건에 맞는 저장 패턴이 없어요."}
          </div>
        ) : (
          filtered.map((entry) => {
            const isOpen = session?.libId === entry.id;
            const deleting = deletingKeys.includes(`${entry.source}:${entry.id}`);
            const disabled = busyId === entry.id || deleting;
            return (
              <div
                key={`${entry.source}:${entry.id}`}
                className="sim-lib-card"
                data-testid={`similar-lib-card-${entry.id}`}
                data-source={entry.source}
              >
                <div className="sim-lib-card-top">
                  <div className="sim-lib-card-mini">
                    <MiniCandles
                      bars={entry.summary.bars}
                      coreStartIndex={entry.summary.coreStartIndex}
                      width={64}
                      height={36}
                      variant="ref"
                      showMa
                    />
                  </div>
                  <div className="sim-lib-card-main">
                    <div className="sim-lib-card-title-row">
                      <span className="sim-lib-card-name">{entry.summary.name}</span>
                      {isOpen && <span className="sim-badge sim-badge-open">열림</span>}
                      <button
                        type="button"
                        className="sim-lib-del-btn"
                        data-testid={`similar-lib-delete-${entry.id}`}
                        aria-label={`${entry.summary.name} 삭제`}
                        title="패턴 삭제"
                        disabled={disabled}
                        onClick={() => void deleteWithUndo(entry.id, entry.source)}
                      >
                        🗑
                      </button>
                    </div>
                    <div className="sim-lib-card-meta">
                      <span>{entry.summary.stockName ?? entry.summary.code ?? "특징 패턴"}</span>
                      <span>·</span>
                      <span>{entry.summary.barCount}봉</span>
                      <span>·</span>
                      <span>{filtersSummaryText(entry.summary.filters)}</span>
                      <span>·</span>
                      <span>★{entry.summary.bookmarkCount}</span>
                      {entry.summary.savedLastDay && (
                        <>
                          <span>·</span>
                          <span>{formatShortDate(entry.summary.savedLastDay)}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>{entry.source === "account" ? "동기화" : "이 브라우저"}</span>
                    </div>
                    {entry.summary.memo && <p className="sim-lib-card-memo">{entry.summary.memo}</p>}
                    {entry.summary.tags.length > 0 && (
                      <div className="sim-lib-card-tags">
                        {entry.summary.tags.map((tag) => (
                          <span key={tag} className="sim-lib-card-tag">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <div className="sim-lib-card-actions">
                  <button
                    type="button"
                    className="sim-btn-ghost"
                    data-testid={`similar-lib-load-${entry.id}`}
                    disabled={disabled}
                    onClick={() => void handleLoadSnapshot(entry)}
                  >
                    불러오기
                  </button>
                  <button
                    type="button"
                    className="sim-btn-primary"
                    data-testid={`similar-lib-research-${entry.id}`}
                    disabled={disabled}
                    onClick={() => void handleResearchToday(entry)}
                  >
                    ↻ 오늘 시장에서 다시 찾기
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {recentHistory.length > 0 && (
        <div className="sim-lib-history" data-testid="similar-library-history">
          <div className="sim-lib-history-head">최근 검색 · 저장 안 됨</div>
          {recentHistory.map((item, idx) => {
            const { cursorIndex } = visibleMatchesOf(item);
            return (
              <div key={item.id} className="sim-lib-history-row">
                <div className="sim-lib-history-info">
                  <span className="sim-lib-history-name">
                    {item.reference.name ?? item.reference.code ?? "기준 패턴"} · {item.reference.barCount}봉
                  </span>
                  <span className="sim-lib-history-meta">
                    {cursorIndex >= 0 ? `${cursorIndex + 1}번째 보던 중` : `${item.matches.length}건`}
                  </span>
                </div>
                <button
                  type="button"
                  className="sim-btn-ghost"
                  data-testid={`similar-history-resume-${idx}`}
                  onClick={() => handleRestoreHistory(idx)}
                >
                  ↶ 이어 보기
                </button>
              </div>
            );
          })}
        </div>
      )}
    </Popover>
  );
}
