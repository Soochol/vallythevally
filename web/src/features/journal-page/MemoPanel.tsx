import { Kbd } from "../ui/Kbd";
import { DEFAULT_TAGS, type JournalNote, type JournalTrade } from "./journalTypes";
import { appendToMemo } from "./review";
import type { NoteSaveState } from "./usePublicJournalNotes";

interface Props {
  readonly trade: JournalTrade;
  readonly note: JournalNote;
  readonly saveState: NoteSaveState | undefined;
  readonly savedFlash: boolean;
  readonly observations: readonly string[];
  readonly reviewed: boolean;
  readonly hasNext: boolean;
  readonly onToggleTag: (tag: string) => void;
  readonly onMemo: (memo: string) => void;
  readonly onFlush: () => void;
  readonly onNext: () => void;
  readonly onShortcuts: () => void;
}

export const MEMO_INPUT_ID = "journal-memo-input";

function SaveIndicator({ trade, saveState, savedFlash }: Pick<Props, "trade" | "saveState" | "savedFlash">) {
  if (saveState === undefined) return <span className={`jrn-save-ind${savedFlash ? " on" : ""}`}>저장됨</span>;
  const mine = saveState.tradeId === trade.id;
  if (mine && saveState.status === "saving") return <span className="jrn-save-ind on">저장 중</span>;
  return <span className={`jrn-save-ind${mine && saveState.status === "saved" ? " on" : ""}`}>저장됨</span>;
}

export function MemoPanel(props: Props) {
  const { trade, note, saveState, observations, reviewed, hasNext, onToggleTag, onMemo, onFlush, onNext, onShortcuts } = props;
  const failed =
    saveState !== undefined &&
    saveState.status === "error" &&
    (saveState.tradeId === "" || saveState.tradeId === trade.id)
      ? saveState.error
      : null;
  return (
    <div className="jrn-memo-area">
      <h3>
        <label className="page-part-title" htmlFor={MEMO_INPUT_ID}>복기 메모 · 태그</label>
        <SaveIndicator {...props} />
      </h3>
      {failed !== null && (
        <p className="jrn-memo-error" role="alert" data-testid="journal-memo-error">{failed}</p>
      )}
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
        placeholder="왜 샀고, 왜 그때 팔았는지 적어 보세요"
        value={note.memo}
        onChange={(event) => onMemo(event.target.value)}
        onBlur={onFlush}
      />
      <div className="jrn-memo-foot">
        <button type="button" className="btn" data-testid="journal-next-trade" disabled={!hasNext} onClick={onNext}>
          {reviewed ? "저장하고 다음 매매" : "다음 매매"} <Kbd aria-hidden="true">Ctrl Enter</Kbd>
        </button>
        <span className="jrn-mute">{reviewed ? (hasNext ? "" : "모두 복기했습니다") : "아직 복기하지 않았습니다"}</span>
        <span className="jrn-grow" />
        <button type="button" className="jrn-txt-btn" data-testid="journal-shortcuts" onClick={onShortcuts}>단축키</button>
      </div>
      {observations.length > 0 && (
        <section className="jrn-observations" aria-label="눈에 띄는 점">
          <h3><span className="page-part-title">눈에 띄는 점</span></h3>
          <ul>
            {observations.map((line) => {
              const added = note.memo.includes(line);
              return (
                <li key={line}>
                  <span>{line}</span>
                  <button type="button" className="jrn-txt-btn" disabled={added} onClick={() => onMemo(appendToMemo(note.memo, line))}>
                    {added ? "넣었습니다" : "메모에 넣기"}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
