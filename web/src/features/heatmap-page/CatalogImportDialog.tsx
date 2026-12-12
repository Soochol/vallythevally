import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { HeatmapTheme } from "../../api/generated/HeatmapTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import { useSymbolInfos, useSymbolSearch } from "../../api/queries";
import {
  type CatalogImportMode,
  catalogSymbolCount,
  formatCatalogUpdatedDate,
  previewCatalogImport,
} from "../../lib/heatmapCatalog";
import { DialogFrame } from "../../ui/DialogParts";
import { ChevronIcon, ChevronRightIcon, CloseIcon, SearchIcon } from "../../ui/icons";
import { Badge } from "../ui/Badge";
import { Notice } from "../ui/Notice";

interface CatalogImportDialogProps {
  catalog: HeatmapCatalog;
  mine: readonly HeatmapTheme[];
  names: ReadonlyMap<SymbolCode, string>;
  onImport(pickedIds: ReadonlySet<string>, mode: CatalogImportMode): void;
  onClose(): void;
}

const SAME_LABEL: Record<CatalogImportMode, string> = {
  "add-new": "건너뜀",
  "update-same": "갱신",
  replace: "바뀜",
};

export function CatalogImportDialog({ catalog, mine, names, onImport, onClose }: CatalogImportDialogProps) {
  const titleId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(catalog.themes.map((theme) => theme.id)));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<CatalogImportMode>("add-new");
  const [confirmReplace, setConfirmReplace] = useState(false);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const hasMine = mine.length > 0;
  const effectiveMode: CatalogImportMode = hasMine ? mode : "add-new";
  const mineNames = useMemo(() => new Set(mine.map((theme) => theme.name)), [mine]);
  const updatedDate = useMemo(() => formatCatalogUpdatedDate(catalog.updatedAtMs), [catalog.updatedAtMs]);

  const expandedUnknownCodes = useMemo(() => {
    const unresolved = new Set<SymbolCode>();
    for (const theme of catalog.themes) {
      if (!expanded.has(theme.id)) continue;
      for (const code of theme.symbols) {
        if (!names.has(code)) unresolved.add(code);
      }
    }
    return [...unresolved];
  }, [catalog.themes, expanded, names]);

  const expandedInfos = useSymbolInfos(expandedUnknownCodes);
  const resolvedNames = useMemo(() => {
    const map = new Map(names);
    for (const info of expandedInfos) map.set(info.code, info.name);
    return map;
  }, [names, expandedInfos]);

  const needle = query.trim().toLowerCase();
  const symbolSearch = useSymbolSearch(query.trim());
  const matchedCodes = useMemo(
    () => new Set((symbolSearch.data?.rows ?? []).map((row) => row.code)),
    [symbolSearch.data],
  );

  const shown = useMemo(() => {
    if (!needle) return catalog.themes;
    return catalog.themes.filter((theme) => {
      if (theme.name.toLowerCase().includes(needle)) return true;
      return theme.symbols.some((code) => {
        if (code.toLowerCase().includes(needle)) return true;
        if (matchedCodes.has(code)) return true;
        const stockName = resolvedNames.get(code);
        return stockName !== undefined && stockName.toLowerCase().includes(needle);
      });
    });
  }, [catalog.themes, needle, matchedCodes, resolvedNames]);

  const pickedThemes = useMemo(
    () => catalog.themes.filter((theme) => picked.has(theme.id)),
    [catalog.themes, picked],
  );

  const preview = useMemo(
    () => previewCatalogImport(mine, catalog.themes, picked, effectiveMode),
    [mine, catalog.themes, picked, effectiveMode],
  );

  const togglePicked = (id: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setConfirmReplace(false);
  };

  const toggleExpanded = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllShown = () => {
    setPicked((current) => {
      const next = new Set(current);
      for (const theme of shown) next.add(theme.id);
      return next;
    });
    setConfirmReplace(false);
  };

  const clearAllShown = () => {
    setPicked((current) => {
      const next = new Set(current);
      for (const theme of shown) next.delete(theme.id);
      return next;
    });
    setConfirmReplace(false);
  };

  const handleSubmit = () => {
    if (pickedThemes.length === 0) return;
    if (effectiveMode === "replace" && !confirmReplace) {
      setConfirmReplace(true);
      return;
    }
    onImport(picked, effectiveMode);
    onClose();
  };

  const summaryParts = [`추가 ${preview.added.length}`];
  if (hasMine && effectiveMode !== "replace") {
    summaryParts.push(`갱신 ${preview.updated.length}`, `건너뜀 ${preview.skipped.length}`);
  }
  if (preview.overThemeLimit.length > 0) {
    summaryParts.push(`상한 초과 ${preview.overThemeLimit.length}`);
  }

  const submitLabel = effectiveMode === "replace"
    ? confirmReplace
      ? `내 테마 ${mine.length}개를 바꾸기`
      : "전체 바꾸기…"
    : `${pickedThemes.length}개 가져오기`;

  return (
    <DialogFrame
      labelledBy={titleId}
      width="w-[640px] max-w-[calc(100vw-24px)]"
      panelClassName="hm-cat-dialog"
      solid
      onClose={onClose}
    >
      <div className="ui-dialog-head">
        <div className="hm-cat-head-title">
          <h2 id={titleId}>서버 추천 테마 가져오기</h2>
          <span className="hm-cat-meta">
            v{catalog.version}
            {updatedDate ? ` · ${updatedDate} 갱신` : ""}
          </span>
        </div>
        <button type="button" className="icon-btn hm-sheet-close" aria-label="닫기" onClick={onClose}>
          <CloseIcon size={16} />
        </button>
      </div>

      <div className="hm-cat-tools">
        <div className="hm-cat-search">
          <SearchIcon size={13} />
          <input
            ref={searchRef}
            type="search"
            aria-label="추천 테마 찾기"
            placeholder="테마·종목 이름으로 찾기"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <button type="button" className="btn btn-sm" onClick={selectAllShown}>모두 선택</button>
        <button type="button" className="btn btn-sm" onClick={clearAllShown}>모두 해제</button>
        <span className="hm-cat-count">
          {catalog.themes.length}개 중 {pickedThemes.length}개 · 종목 {catalogSymbolCount(pickedThemes)}
        </span>
      </div>

      <div className="hm-cat-list">
        {shown.length === 0 ? (
          <p className="hm-cat-empty">찾는 테마가 없습니다.</p>
        ) : (
          shown.map((theme) => {
            const isPicked = picked.has(theme.id);
            const isExpanded = expanded.has(theme.id);
            const hasSame = hasMine && mineNames.has(theme.name);
            return (
              <div key={theme.id} className="hm-cat-item">
                <div className="hm-cat-item-row">
                  <label className="hm-cat-item-label">
                    <input
                      type="checkbox"
                      checked={isPicked}
                      onChange={() => togglePicked(theme.id)}
                    />
                    <span className="hm-cat-item-name">{theme.name}</span>
                  </label>
                  {hasSame && <Badge tone="neutral">이미 있음 · {SAME_LABEL[effectiveMode]}</Badge>}
                  <span className="hm-cat-item-count">{theme.symbols.length}종목</span>
                  <button
                    type="button"
                    className="hm-cat-exp"
                    aria-expanded={isExpanded}
                    aria-label={`${theme.name} 종목 보기`}
                    onClick={() => toggleExpanded(theme.id)}
                  >
                    {isExpanded ? <ChevronIcon size={12} /> : <ChevronRightIcon size={12} />}
                  </button>
                </div>
                {isExpanded && (
                  <div className="hm-cat-chips">
                    {theme.symbols.map((code) => (
                      <span key={code} className="hm-cat-chip">
                        {resolvedNames.get(code) ?? code}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {hasMine && (
        <div className="hm-cat-modes" role="radiogroup" aria-label="가져오는 방식">
          <label className="hm-cat-mode">
            <input
              type="radio"
              name="catalog-import-mode"
              value="add-new"
              checked={mode === "add-new"}
              onChange={() => {
                setMode("add-new");
                setConfirmReplace(false);
              }}
            />
            <span>
              <strong>새 테마만 추가 (기본)</strong>
              <small>내 테마에 없는 이름만 맨 뒤에 붙입니다. 내가 고친 테마는 그대로입니다.</small>
            </span>
          </label>
          <label className="hm-cat-mode">
            <input
              type="radio"
              name="catalog-import-mode"
              value="update-same"
              checked={mode === "update-same"}
              onChange={() => {
                setMode("update-same");
                setConfirmReplace(false);
              }}
            />
            <span>
              <strong>같은 이름은 서버 것으로 갱신</strong>
              <small>새 테마를 붙이고, 이름이 같은 내 테마의 종목을 서버 추천으로 바꿉니다. 자리는 그대로입니다.</small>
            </span>
          </label>
          <label className="hm-cat-mode">
            <input
              type="radio"
              name="catalog-import-mode"
              value="replace"
              checked={mode === "replace"}
              onChange={() => {
                setMode("replace");
                setConfirmReplace(false);
              }}
            />
            <span>
              <strong>전체 바꾸기 (초기화)</strong>
              <small>내 테마 {mine.length}개를 모두 지우고 고른 추천 테마로 바꿉니다. 바로 되돌릴 수 있습니다.</small>
            </span>
          </label>
        </div>
      )}

      {confirmReplace && (
        <div className="hm-cat-warn">
          <Notice tone="danger">
            내 테마 {mine.length}개(종목 {catalogSymbolCount(mine)})가 지워지고 추천 테마 {pickedThemes.length}개로 바뀝니다. 토스트의 되돌리기나 Ctrl+Z로 되돌릴 수 있습니다.
          </Notice>
        </div>
      )}

      <div className="ui-dialog-foot hm-cat-foot">
        <span className="hm-cat-summary">{summaryParts.join(" · ")}</span>
        <button type="button" className="btn" onClick={onClose}>취소</button>
        <button
          type="button"
          className={confirmReplace ? "btn-danger" : "btn-primary"}
          disabled={pickedThemes.length === 0}
          onClick={handleSubmit}
        >
          {submitLabel}
        </button>
      </div>
    </DialogFrame>
  );
}
