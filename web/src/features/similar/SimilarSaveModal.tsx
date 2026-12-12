import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { WindowId } from "../../layout/kinds";
import { isPublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore, type SearchSession } from "../../stores/similar";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { defaultPatternName, filtersSummaryText } from "../../stores/similarExplain";
import {
  MAX_PATTERN_MEMO,
  MAX_PATTERN_NAME,
  MAX_PATTERN_TAGS,
  MAX_TAG_LENGTH,
  normalizeTags,
  suggestTagsForSession,
  useSimilarLibraryStore,
  type PatternStorageSource,
} from "./libraryStore";
import { MiniCandles } from "./MiniCandles";
import "./similar.css";
import "./similarLibrary.css";

interface SimilarSaveModalProps {
  open: boolean;
  winId: WindowId;
  session: SearchSession;
  onClose: () => void;
}

export function SimilarSaveModal({ open, winId, session, onClose }: SimilarSaveModalProps) {
  const titleId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const accountState = useAccountStore((s) => s.status?.state);
  const canSync = !isPublicMode() || accountState === "signed_in";
  const accountItems = useSimilarLibraryStore((s) => s.accountItems);
  const localItems = useSimilarLibraryStore((s) => s.localItems);
  const saveFromSession = useSimilarLibraryStore((s) => s.saveFromSession);

  const existingEntry = useMemo(() => {
    if (!session.libId) return null;
    return (
      accountItems.find((e) => e.id === session.libId) ??
      localItems.find((e) => e.id === session.libId) ??
      null
    );
  }, [accountItems, localItems, session.libId]);

  const suggestedTags = useMemo(() => suggestTagsForSession(session), [session]);
  const existingLibraryTags = useMemo(() => {
    const set = new Set<string>();
    for (const item of [...accountItems, ...localItems]) {
      for (const tag of item.summary.tags) set.add(tag);
    }
    return [...set];
  }, [accountItems, localItems]);

  const [name, setName] = useState("");
  const [memo, setMemo] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [target, setTarget] = useState<PatternStorageSource>(canSync ? "account" : "local");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setName(existingEntry?.summary.name ?? session.libName ?? defaultPatternName(session.reference));
    setMemo(existingEntry?.summary.memo ?? "");
    setTags(existingEntry ? [...existingEntry.summary.tags] : suggestedTags.slice(0, 3));
    setTagDraft("");
    setTarget(
      existingEntry
        ? existingEntry.source === "account" && !canSync
          ? "local"
          : existingEntry.source
        : canSync
          ? "account"
          : "local",
    );
    setError(null);
    setSaving(false);
    requestAnimationFrame(() => {
      const input = nameInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
  }, [open, session.id]);

  if (!open) return null;

  const canOverwrite =
    existingEntry !== null &&
    existingEntry.source === target &&
    (existingEntry.source === "local" || canSync);

  const commitTagDraft = (raw: string) => {
    const parts = raw.split(",");
    setTags((prev) => normalizeTags([...prev, ...parts]));
    setTagDraft("");
  };

  const addSuggestedTag = (chip: string) => {
    setTags((prev) => normalizeTags([...prev, chip]));
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((t) => t !== tag));
  };

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitTagDraft(tagDraft);
    } else if (e.key === "Backspace" && tagDraft === "" && tags.length > 0) {
      e.preventDefault();
      setTags((prev) => prev.slice(0, -1));
    }
  };

  const submit = async (mode: "new" | "overwrite") => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("패턴 이름을 입력해 주세요");
      nameInputRef.current?.focus();
      return;
    }
    const finalTags = tagDraft.trim() ? normalizeTags([...tags, ...tagDraft.split(",")]) : tags;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveFromSession(session, {
        mode,
        existingId: existingEntry?.id ?? null,
        existingSource: existingEntry?.source,
        name: trimmed,
        memo,
        tags: finalTags,
        target,
      });
      useSimilarStore.getState().markSaved(winId, session.id, saved.id, saved.name, saved.savedLastDay, saved.updatedAt);
      const where = target === "account" ? "계정 동기화" : "이 브라우저 저장";
      useSelectionStore.getState().showToast(`‘${saved.name}’ 저장했어요 · ${where}`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "패턴을 저장하지 못했습니다");
    } finally {
      setSaving(false);
    }
  };

  const handleModalKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !saving) {
      e.preventDefault();
      void submit(canOverwrite ? "overwrite" : "new");
    }
  };

  const quickChips = normalizeTags([...suggestedTags, ...existingLibraryTags]).filter(
    (chip) => !tags.includes(chip),
  );

  return (
    <DialogFrame
      solid
      panelClassName="dialog-raised"
      labelledBy={titleId}
      onClose={onClose}
      width="w-[min(480px,calc(100vw-32px))]"
    >
      <div className="sim-save-modal" data-testid="similar-save-modal" onKeyDown={handleModalKeyDown}>
        <div className="sim-modal-head">
          <h3 id={titleId} className="sim-modal-title">
            {canOverwrite ? "패턴 저장 · 덮어쓰기" : "패턴 저장"}
          </h3>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="sim-save-body">
          {error && (
            <div className="sim-error-bar" role="alert">
              {error}
            </div>
          )}

          <label className="sim-field">
            <span className="sim-field-label">이름</span>
            <input
              ref={nameInputRef}
              type="text"
              className="sim-input"
              data-testid="similar-save-name"
              maxLength={MAX_PATTERN_NAME}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <label className="sim-field">
            <span className="sim-field-label">
              메모 <span className="sim-field-count">{memo.length}/{MAX_PATTERN_MEMO}</span>
            </span>
            <textarea
              className="sim-textarea"
              data-testid="similar-save-memo"
              rows={2}
              maxLength={MAX_PATTERN_MEMO}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="예) 정배열 눌림 뒤 20선 지지 양봉. 거래량 줄며 눌리면 더 좋음"
            />
          </label>

          <div className="sim-field">
            <span className="sim-field-label">
              태그 <span className="sim-field-count">{tags.length}/{MAX_PATTERN_TAGS}</span>
            </span>
            <div className="sim-tag-editor">
              {tags.map((tag) => (
                <span key={tag} className="sim-tag-chip" data-testid="similar-save-tag-chip">
                  <span>#{tag}</span>
                  <button
                    type="button"
                    className="sim-tag-remove"
                    aria-label={`${tag} 태그 제거`}
                    onClick={() => removeTag(tag)}
                  >
                    ×
                  </button>
                </span>
              ))}
              {tags.length < MAX_PATTERN_TAGS && (
                <input
                  type="text"
                  className="sim-tag-input"
                  data-testid="similar-save-tag-input"
                  maxLength={MAX_TAG_LENGTH}
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={handleTagKeyDown}
                  placeholder="Enter·쉼표로 추가"
                />
              )}
            </div>
            {quickChips.length > 0 && tags.length < MAX_PATTERN_TAGS && (
              <div className="sim-tag-suggestions">
                {quickChips.slice(0, 6).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="sim-tag-suggest-btn"
                    onClick={() => addSuggestedTag(chip)}
                  >
                    +{chip}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="sim-save-summary">
            <div className="sim-save-preview">
              <MiniCandles
                bars={session.reference.bars}
                coreStartIndex={session.reference.coreStartIndex}
                width={96}
                height={48}
                variant="ref"
                showMa
              />
            </div>
            <ul className="sim-save-checks">
              <li>✓ 기준 {session.reference.barCount}봉 (모양·특징 그대로 보관)</li>
              <li>✓ 조건: {filtersSummaryText(session.filters)}</li>
              <li>✓ ★ {session.bookmarks.length}건 · 결과 {session.matches.length}건 스냅숏</li>
            </ul>
          </div>

          <div className="sim-field">
            <span className="sim-field-label">저장 위치</span>
            <div className="sim-target-seg" role="radiogroup" aria-label="저장 위치">
              <button
                type="button"
                role="radio"
                aria-checked={target === "account"}
                disabled={!canSync}
                className="sim-target-btn"
                data-testid="similar-save-target-account"
                onClick={() => setTarget("account")}
              >
                계정에 동기화
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={target === "local"}
                className="sim-target-btn"
                data-testid="similar-save-target-local"
                onClick={() => setTarget("local")}
              >
                이 브라우저만
              </button>
            </div>
            {!canSync && (
              <span className="sim-field-hint">로그인하면 다른 기기에도 동기화할 수 있어요</span>
            )}
          </div>
        </div>

        <div className="sim-save-foot">
          <button type="button" className="sim-btn-ghost" onClick={onClose} disabled={saving}>
            취소
          </button>
          <div className="sim-save-actions">
            {canOverwrite ? (
              <>
                <button
                  type="button"
                  className="sim-btn-ghost"
                  data-testid="similar-save-new"
                  disabled={saving}
                  onClick={() => void submit("new")}
                >
                  새로 저장
                </button>
                <button
                  type="button"
                  className="sim-btn-primary"
                  data-testid="similar-save-overwrite"
                  disabled={saving}
                  onClick={() => void submit("overwrite")}
                >
                  덮어쓰기
                </button>
              </>
            ) : (
              <button
                type="button"
                className="sim-btn-primary"
                data-testid="similar-save-submit"
                disabled={saving}
                onClick={() => void submit("new")}
              >
                저장
              </button>
            )}
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}
