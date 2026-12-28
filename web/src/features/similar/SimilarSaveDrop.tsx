import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { WindowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import type { SearchSession } from "../../stores/similar";
import { DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { TextButton } from "../ui/WindowRows";
import { MAX_PATTERN_MEMO, MAX_PATTERN_NAME, MAX_PATTERN_TAGS, MAX_TAG_LENGTH, normalizeTags, suggestTagsForSession } from "./libraryStore";
import { noteOf, savedEntryOf, saveShape, type ShapeNote } from "./saveShape";

const sameNote = (a: ShapeNote, b: ShapeNote) => a.name === b.name && a.memo === b.memo && a.tags.join() === b.tags.join();

interface SimilarSaveDropProps {
  readonly anchor: RefObject<HTMLButtonElement | null>;
  readonly winId: WindowId;
  readonly session: SearchSession;
  readonly onClose: () => void;
}

export function SimilarSaveDrop({ anchor, winId, session, onClose }: SimilarSaveDropProps) {
  const [original] = useState(() => noteOf(session));
  const [name, setName] = useState(original.name);
  const [memo, setMemo] = useState(original.memo);
  const [tags, setTags] = useState<readonly string[]>(original.tags);
  const [tagDraft, setTagDraft] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const asksHow = session.dirty;

  useEffect(() => nameInput.current?.select(), []);

  const addTags = (raw: string) => {
    setTags((prev) => normalizeTags([...prev, ...raw.split(",")]));
    setTagDraft("");
  };

  const save = async (mode: "new" | "overwrite") => {
    const note: ShapeNote = { name: name.trim() || original.name, memo, tags: normalizeTags([...tags, ...tagDraft.split(",")]) };
    onClose();
    if (!asksHow && sameNote(note, original)) return;
    try {
      await saveShape(winId, session, note, mode);
    } catch (err) {
      useSelectionStore.getState().showToast(err instanceof Error ? err.message : "모양을 저장하지 못했습니다", { tone: "error" });
    }
  };

  const finish = () => {
    if (asksHow) onClose();
    else void save("overwrite");
  };

  const confirmOnEnter = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void save("overwrite");
  };

  const editTags = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.key === "Enter" && tagDraft.trim() !== "") || e.key === ",") {
      e.preventDefault();
      addTags(tagDraft);
    } else if (e.key === "Backspace" && tagDraft === "") {
      setTags((prev) => prev.slice(0, -1));
    } else {
      confirmOnEnter(e);
    }
  };

  const suggested = suggestTagsForSession(session).filter((tag) => !tags.includes(tag));
  const hasRoom = tags.length < MAX_PATTERN_TAGS;

  return (
    <SettingsDrop
      anchor={anchor}
      label="저장한 모양"
      testId="similar-save-drop"
      size="small"
      onClose={finish}
      footer={
        asksHow ? (
          <>
            <TextButton data-testid="similar-save-new" onClick={() => void save("new")}>새로 저장</TextButton>
            <TextButton data-testid="similar-save-overwrite" onClick={() => void save("overwrite")}>덮어쓰기</TextButton>
          </>
        ) : undefined
      }
    >
      <div className="sim-save">
        <DropRow label="이름">
          <input
            ref={nameInput}
            type="text"
            autoFocus
            className="sim-save-input"
            data-testid="similar-save-name"
            aria-label="이름"
            maxLength={MAX_PATTERN_NAME}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={confirmOnEnter}
          />
        </DropRow>
        <DropRow label="메모">
          <input
            type="text"
            className="sim-save-input"
            data-testid="similar-save-memo"
            aria-label="메모"
            maxLength={MAX_PATTERN_MEMO}
            placeholder="예: 20선에서 눌린 뒤 양봉"
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            onKeyDown={confirmOnEnter}
          />
        </DropRow>
        <DropRow label="태그">
          <div className="sim-save-tags">
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className="sim-save-tag"
                data-testid="similar-save-tag-chip"
                title="누르면 뺍니다"
                aria-label={`${tag} 태그 빼기`}
                onClick={() => setTags((prev) => prev.filter((kept) => kept !== tag))}
              >
                {tag}
              </button>
            ))}
            {hasRoom && (
              <input
                type="text"
                className="sim-save-input"
                data-testid="similar-save-tag-input"
                aria-label="태그 더하기"
                maxLength={MAX_TAG_LENGTH}
                placeholder="태그 더하기"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={editTags}
              />
            )}
          </div>
          {hasRoom && suggested.length > 0 && (
            <div className="sim-save-tags">
              {suggested.map((tag) => (
                <TextButton key={tag} onClick={() => addTags(tag)}>+{tag}</TextButton>
              ))}
            </div>
          )}
        </DropRow>
        {savedEntryOf(session)?.source === "local" && <p className="drop-note">이 브라우저에만 저장됩니다</p>}
      </div>
    </SettingsDrop>
  );
}
