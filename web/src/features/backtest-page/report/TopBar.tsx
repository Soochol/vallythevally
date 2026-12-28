import { useState } from "react";
import { PageFloat } from "../../pages/PageDrop";
import { MAX_NAME_CHARS } from "../drawer";
import type { SaveState } from "./useStrategies";

const STATE_TEXT: Record<SaveState, string> = { new: "저장하지 않은 전략", saved: "저장됨", changed: "저장한 뒤 바뀐 곳이 있음" };

interface Props {
  name: string;
  state: SaveState;
  busy: boolean;
  count: number | null;
  canUndo: boolean;
  codeOpen: boolean;
  onRename: (name: string) => void;
  onNew: () => void;
  onMine: () => void;
  onSave: () => void;
  onUndo: () => void;
  onToggleCode: () => void;
}

export function TopBar({ name, state, busy, count, canUndo, codeOpen, onRename, onNew, onMine, onSave, onUndo, onToggleCode }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() !== "" && draft.trim() !== name) onRename(draft);
    setDraft(null);
  };
  return (
    <div className="bt-topbar">
      <input
        className="bt-name"
        size={Math.max(6, Array.from(draft ?? name).length + 1)}
        aria-label="전략 이름"
        title={name}
        maxLength={MAX_NAME_CHARS}
        value={draft ?? name}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") event.currentTarget.blur();
          else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
            requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
          }
        }}
      />
      <span className="bt-save-state" aria-label="저장 상태" data-saved={state === "saved" ? "" : undefined}>
        {STATE_TEXT[state]}
      </span>
      <PageFloat>
        <div className="bt-topbar-actions" role="group" aria-label="전략">
          <button type="button" className="btn" onClick={onNew}>
            새 전략
          </button>
          <button type="button" className="btn" onClick={onMine}>
            내 전략{count === null ? "" : ` ${count}개`}
          </button>
          <button type="button" className="btn" disabled={busy || state === "saved"} onClick={onSave} title="저장 (Ctrl+S)">
            저장
          </button>
          <button type="button" className="btn btn-ghost" disabled={!canUndo} onClick={onUndo}>
            되돌리기
          </button>
          <button type="button" className="btn btn-line" aria-pressed={codeOpen} onClick={onToggleCode}>
            전략 코드
          </button>
        </div>
      </PageFloat>
    </div>
  );
}
