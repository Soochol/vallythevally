import type { ReactNode } from "react";
import { DEFAULT_TAGS, type JournalNote } from "./journalTypes";
import type { NoteSaveState } from "./usePublicJournalNotes";

interface Props {
  readonly note: JournalNote;
  readonly saveState: NoteSaveState | undefined;
  readonly savedFlash: boolean;
  readonly held: boolean;
  readonly children?: ReactNode;
  readonly onToggleTag: (tag: string) => void;
  readonly onMemo: (memo: string) => void;
  readonly onFlush: () => void;
}

export const MEMO_INPUT_ID = "journal-memo-input";

function SaveIndicator({ saveState, savedFlash }: Pick<Props, "saveState" | "savedFlash">) {
  if (saveState === undefined) return <span className={`jrn-save-ind${savedFlash ? " on" : ""}`}>저장됨</span>;
  if (saveState.status === "saving") return <span className="jrn-save-ind on">저장 중</span>;
  return <span className={`jrn-save-ind${saveState.status === "saved" ? " on" : ""}`}>저장됨</span>;
}

export function MemoPanel(props: Props) {
  const { note, saveState, held, children, onToggleTag, onMemo, onFlush } = props;
  const failed = saveState?.status === "error" ? saveState.error : null;
  return (
    <div className="jrn-memo-area">
      <h3>
        <label className="page-part-title" htmlFor={MEMO_INPUT_ID}>메모</label>
        <SaveIndicator {...props} />
      </h3>
      {failed !== null && (
        <p className="jrn-memo-error" role="alert" data-testid="journal-memo-error">{failed}</p>
      )}
      {children}
      <div className="jrn-memo-tags">
        {DEFAULT_TAGS.map((tag) => (
          <button
            key={tag}
            type="button"
            className="ui-chip jrn-m-tag"
            data-size="xs"
            aria-pressed={note.tags.includes(tag)}
            onClick={() => onToggleTag(tag)}
          >
            {`#${tag}`}
          </button>
        ))}
      </div>
      <textarea
        id={MEMO_INPUT_ID}
        data-testid="journal-memo-input"
        placeholder={held ? "왜 샀나, 어디서 팔까" : "왜 사고 왜 팔았나"}
        value={note.memo}
        onChange={(event) => onMemo(event.target.value)}
        onBlur={onFlush}
      />
    </div>
  );
}
