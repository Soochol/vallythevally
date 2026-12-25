import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import type { HeatmapTheme } from "../../api/generated/HeatmapTheme";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import { publishCatalog } from "../../api/heatmapCatalog";
import { heatmapThemesQuery } from "../../api/heatmapThemes";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfos } from "../../api/queries";
import { catalogDiff, isCatalogDiffEmpty } from "../../lib/heatmapCatalog";
import { DialogFrame } from "../../ui/DialogParts";
import { ChevronIcon, ChevronRightIcon, CloseIcon } from "../../ui/icons";
import { Badge } from "../ui/Badge";
import { Notice } from "../ui/Notice";
import { toward } from "../../lib/josa";

const MAX_PUBLISH_NOTE_CHARS = 40;

interface CatalogPublishDialogProps {
  catalog: HeatmapCatalog;
  mine: readonly HeatmapTheme[];
  names: ReadonlyMap<SymbolCode, string>;
  onPublished(saved: HeatmapCatalog, note: string): void;
  onClose(): void;
}

export function CatalogPublishDialog({ catalog, mine, names, onPublished, onClose }: CatalogPublishDialogProps) {
  const client = useQueryClient();
  const titleId = useId();
  const noteId = useId();
  const [baseCatalog, setBaseCatalog] = useState<HeatmapCatalog>(catalog);
  const [note, setNote] = useState("");
  const [conflictVersion, setConflictVersion] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const themesQuery = useQuery({ ...heatmapThemesQuery, staleTime: 0 });
  const sourceThemes = themesQuery.data?.themes ?? mine;
  const diff = useMemo(() => catalogDiff(baseCatalog.themes, sourceThemes), [baseCatalog.themes, sourceThemes]);
  const unchanged = isCatalogDiffEmpty(diff);

  const unresolvedCodes = useMemo(() => {
    const missing = new Set<SymbolCode>();
    for (const item of diff.changed) {
      if (!expanded.has(`chg:${item.name}`)) continue;
      for (const code of item.plus) if (!names.has(code)) missing.add(code);
      for (const code of item.minus) if (!names.has(code)) missing.add(code);
    }
    for (const theme of diff.added) {
      if (!expanded.has(`add:${theme.name}`)) continue;
      for (const code of theme.symbols) if (!names.has(code)) missing.add(code);
    }
    for (const theme of diff.removed) {
      if (!expanded.has(`rm:${theme.name}`)) continue;
      for (const code of theme.symbols) if (!names.has(code)) missing.add(code);
    }
    return [...missing];
  }, [diff, expanded, names]);

  const extraInfos = useSymbolInfos(unresolvedCodes);
  const resolvedNames = useMemo(() => {
    const map = new Map(names);
    for (const info of extraInfos) map.set(info.code, info.name);
    return map;
  }, [names, extraInfos]);

  const toggleRow = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handlePublish = async () => {
    if (unchanged || publishing) return;
    setPublishing(true);
    setError(null);
    setConflictVersion(null);
    try {
      const trimmedNote = note.trim();
      const result = await publishCatalog(client, baseCatalog.version, sourceThemes, trimmedNote || undefined);
      if (result.ok) {
        onPublished(result.catalog, trimmedNote);
        onClose();
        return;
      }
      setBaseCatalog(result.latest);
      setConflictVersion(result.latest.version);
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : "추천 테마를 게시하지 못했습니다");
    } finally {
      setPublishing(false);
    }
  };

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
          <h2 id={titleId}>서버 공용 테마로 게시</h2>
          <Badge tone="warning">운영자</Badge>
        </div>
        <button type="button" className="icon-btn hm-sheet-close" aria-label="닫기" onClick={onClose}>
          <CloseIcon size={16} />
        </button>
      </div>

      <div className="hm-cat-tools">
        <span className="hm-cat-count">
          원본: 내 히트맵 {sourceThemes.length}개 → 대상: 추천 테마 v{baseCatalog.version} ({baseCatalog.themes.length}개)
        </span>
      </div>

      {conflictVersion !== null && (
        <div className="hm-cat-warn">
          <Notice tone="warning">
            다른 곳에서 먼저 게시했습니다(v{conflictVersion}). 바뀐 내용을 다시 확인하세요.
          </Notice>
        </div>
      )}

      {error !== null && (
        <div className="hm-cat-warn">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}

      <div className="hm-cat-diffbox">
        <p className="hm-cat-diff-summary">
          <strong className="hm-cat-diff-plus">+ 추가 {diff.added.length}</strong>
          {" · "}
          <strong className="hm-cat-diff-minus">− 삭제 {diff.removed.length}</strong>
          {" · "}
          <strong className="hm-cat-diff-chg">~ 변경 {diff.changed.length}</strong>
        </p>

        {unchanged && <p className="hm-cat-empty">바뀐 것이 없습니다. 추천 테마와 같습니다.</p>}

        {diff.added.map((theme) => {
          const key = `add:${theme.name}`;
          const isOpen = expanded.has(key);
          return (
            <div key={key} className="hm-cat-diffrow">
              <div className="hm-cat-diffrow-head">
                <span className="hm-cat-diff-tag hm-cat-diff-plus">+</span>
                <span className="hm-cat-diff-name">{theme.name}</span>
                <span className="hm-cat-item-count">{theme.symbols.length}종목</span>
                <button
                  type="button"
                  className="hm-cat-exp"
                  aria-expanded={isOpen}
                  aria-label={`${theme.name} 변경 종목 보기`}
                  onClick={() => toggleRow(key)}
                >
                  {isOpen ? <ChevronIcon size={12} /> : <ChevronRightIcon size={12} />}
                </button>
              </div>
              {isOpen && (
                <div className="hm-cat-diff-chips">
                  {theme.symbols.map((code) => (
                    <span key={code} className="hm-cat-chip hm-cat-chip-plus">+ {resolvedNames.get(code) ?? code}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {diff.removed.map((theme) => {
          const key = `rm:${theme.name}`;
          const isOpen = expanded.has(key);
          return (
            <div key={key} className="hm-cat-diffrow">
              <div className="hm-cat-diffrow-head">
                <span className="hm-cat-diff-tag hm-cat-diff-minus">−</span>
                <span className="hm-cat-diff-name">{theme.name}</span>
                <span className="hm-cat-item-count">{theme.symbols.length}종목 · 이미 가져간 사용자의 사본은 남습니다</span>
                <button
                  type="button"
                  className="hm-cat-exp"
                  aria-expanded={isOpen}
                  aria-label={`${theme.name} 변경 종목 보기`}
                  onClick={() => toggleRow(key)}
                >
                  {isOpen ? <ChevronIcon size={12} /> : <ChevronRightIcon size={12} />}
                </button>
              </div>
              {isOpen && (
                <div className="hm-cat-diff-chips">
                  {theme.symbols.map((code) => (
                    <span key={code} className="hm-cat-chip hm-cat-chip-minus">− {resolvedNames.get(code) ?? code}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {diff.changed.map((item) => {
          const key = `chg:${item.name}`;
          const isOpen = expanded.has(key);
          const parts = [
            item.plus.length > 0 ? `+${item.plus.length}` : "",
            item.minus.length > 0 ? `−${item.minus.length}` : "",
            item.moved ? "순서 바뀜" : "",
          ].filter(Boolean);
          return (
            <div key={key} className="hm-cat-diffrow">
              <div className="hm-cat-diffrow-head">
                <span className="hm-cat-diff-tag hm-cat-diff-chg">~</span>
                <span className="hm-cat-diff-name">{item.name}</span>
                <span className="hm-cat-item-count">{parts.join(" · ")}</span>
                <button
                  type="button"
                  className="hm-cat-exp"
                  aria-expanded={isOpen}
                  aria-label={`${item.name} 변경 종목 보기`}
                  onClick={() => toggleRow(key)}
                >
                  {isOpen ? <ChevronIcon size={12} /> : <ChevronRightIcon size={12} />}
                </button>
              </div>
              {isOpen && (
                <div className="hm-cat-diff-chips">
                  {item.plus.map((code) => (
                    <span key={`p:${code}`} className="hm-cat-chip hm-cat-chip-plus">+ {resolvedNames.get(code) ?? code}</span>
                  ))}
                  {item.minus.map((code) => (
                    <span key={`m:${code}`} className="hm-cat-chip hm-cat-chip-minus">− {resolvedNames.get(code) ?? code}</span>
                  ))}
                  {item.moved && <span className="hm-cat-chip">종목 순서 변경</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="hm-cat-memo-row">
        <label htmlFor={noteId} className="hm-cat-memo-label">메모</label>
        <input
          id={noteId}
          type="text"
          className="ui-field hm-cat-memo-input"
          maxLength={MAX_PUBLISH_NOTE_CHARS}
          placeholder={`이력에 남길 한 줄 (선택, ${MAX_PUBLISH_NOTE_CHARS}자까지)`}
          value={note}
          autoComplete="off"
          onChange={(event) => setNote(event.target.value)}
        />
      </div>

      <div className="ui-dialog-foot hm-cat-foot">
        <span className="hm-cat-summary">v{baseCatalog.version} → v{baseCatalog.version + 1}</span>
        <button type="button" className="btn" disabled={publishing} onClick={onClose}>취소</button>
        <button
          type="button"
          className="btn-primary"
          disabled={unchanged || publishing}
          onClick={() => void handlePublish()}
        >
          {publishing ? "게시 중…" : `${toward(`v${baseCatalog.version + 1}`)} 게시`}
        </button>
      </div>
    </DialogFrame>
  );
}
