import { useEffect, useRef, useState } from "react";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { catalogSymbolCount, formatCatalogUpdatedDate, isCatalogAvailable } from "../../lib/heatmapCatalog";
import { MAX_THEME_NAME_CHARS } from "../../lib/heatmapThemes";
import { EmptyState } from "../overlay/State";
import { useWatchlistImport } from "./useWatchlistImport";

const PREVIEW_CHIP_LIMIT = 12;

interface FirstUseEmptyProps {
  onCreate(name: string): { ok: true; id: string } | { ok: false; problem: string };
  onImport(groups: readonly WatchGroup[]): string[];
  catalog?: HeatmapCatalog;
  onImportAllCatalog?(): void;
  onOpenCatalogImport?(): void;
}

export function FirstUseEmpty({
  onCreate,
  onImport,
  catalog,
  onImportAllCatalog,
  onOpenCatalogImport,
}: FirstUseEmptyProps) {
  const groups = useWatchlistImport();
  const [mode, setMode] = useState<"idle" | "import" | "create">("idle");
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode === "create") nameInput.current?.focus();
  }, [mode]);

  const showCatalog = isCatalogAvailable(catalog) && onImportAllCatalog !== undefined && onOpenCatalogImport !== undefined;
  const updatedDate = showCatalog ? formatCatalogUpdatedDate(catalog.updatedAtMs) : "";
  const previewThemes = showCatalog ? catalog.themes.slice(0, PREVIEW_CHIP_LIMIT) : [];
  const remainingCount = showCatalog ? Math.max(0, catalog.themes.length - PREVIEW_CHIP_LIMIT) : 0;

  return (
    <div className="hm-empty-wrap">
      <EmptyState title="테마가 없습니다">
        <p className="hm-empty-hint">
          히트맵은 내가 고른 종목 묶음인 테마마다 목록과 지도를 보여 줍니다.{" "}
          {showCatalog ? "운영자가 고른 추천 테마를 그대로 가져오거나, " : ""}
          관심종목을 메모대로 나눠 테마로 가져오거나, 빈 테마를 만들어 종목을 넣어 보세요.
        </p>

        {showCatalog && (
          <>
            <div className="hm-empty-reco" role="group" aria-label="서버 추천 테마">
              <div className="hm-empty-reco-head">
                <b>서버 추천 테마</b>
                <span>
                  {catalog.themes.length}개 · 종목 {catalogSymbolCount(catalog.themes)}
                  {updatedDate ? ` · ${updatedDate} 갱신` : ""} · 운영자가 고름
                </span>
              </div>
              <div className="hm-empty-chips">
                {previewThemes.map((theme) => (
                  <span key={theme.id} className="hm-empty-chip">{theme.name}</span>
                ))}
                {remainingCount > 0 && (
                  <span className="hm-empty-chip hm-empty-chip-more">외 {remainingCount}개</span>
                )}
              </div>
              <div className="hm-empty-reco-actions">
                <button type="button" className="btn-primary" onClick={onImportAllCatalog}>
                  추천 테마 {catalog.themes.length}개 모두 가져오기
                </button>
                <button type="button" className="btn" onClick={onOpenCatalogImport}>
                  골라 담기…
                </button>
              </div>
            </div>
            <div className="hm-empty-or" aria-hidden="true"><span>또는</span></div>
          </>
        )}

        <div className="hm-empty-actions">
          <button
            type="button"
            className={showCatalog ? "btn" : "btn-primary"}
            aria-expanded={mode === "import"}
            onClick={() => {
              setMode((current) => (current === "import" ? "idle" : "import"));
              setProblem(null);
              setNotices([]);
            }}
          >
            관심종목에서 가져오기
          </button>
          <button
            type="button"
            className="btn"
            aria-expanded={mode === "create"}
            onClick={() => {
              setMode("create");
              setProblem(null);
              setNotices([]);
              nameInput.current?.focus();
            }}
          >
            테마 직접 만들기
          </button>
        </div>
        {mode === "import" && (
          <div className="hm-empty-panel" role="group" aria-label="관심종목에서 가져오기">
            {groups.length > 1 && (
              <button type="button" className="btn btn-sm" onClick={() => setNotices(onImport(groups))}>
                모두 {groups.length}개
              </button>
            )}
            {groups.map((group) => (
              <button key={group.id} type="button" className="btn btn-sm" onClick={() => setNotices(onImport([group]))}>
                {group.name} {group.symbols.length}
              </button>
            ))}
          </div>
        )}
        {mode === "create" && (
          <form
            className="hm-empty-panel"
            onSubmit={(event) => {
              event.preventDefault();
              const result = onCreate(name);
              if (result.ok) {
                setName("");
                setProblem(null);
              } else {
                setProblem(result.problem);
              }
            }}
          >
            <input
              ref={nameInput}
              className="ui-field hm-empty-input"
              aria-label="새 테마 이름"
              placeholder={`새 테마 이름 (${MAX_THEME_NAME_CHARS}자까지)`}
              value={name}
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
                setProblem(null);
              }}
            />
            <button type="submit" className="btn-primary btn-sm">테마 추가</button>
          </form>
        )}
        {problem && <p className="hm-add-pop-error" role="alert">{problem}</p>}
        {notices.length > 0 && (
          <ul className="hm-add-pop-notices" role="status" aria-label="가져오기 결과">
            {notices.map((notice) => <li key={notice}>{notice}</li>)}
          </ul>
        )}
        <p className="hm-empty-hint">
          {showCatalog ? "가져와도 관심종목과 서버 추천은 그대로 남습니다." : "가져와도 관심종목은 그대로 남습니다."}
        </p>
      </EmptyState>
    </div>
  );
}
