import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { MAX_WATCH_MEMO } from "../../lib/watchlist";
import { useWatchlistStore } from "../../stores/watchlist";
import { Popover } from "../../ui/Popover";
import { PopGroup, PopoverFrame } from "../overlay/PopoverFrame";
import { MEMO_COLOR_NAMES, MEMO_COLORS, memoColorToken } from "./memoColors";
import { MEMO_ICON_NAMES, MEMO_ICONS, MemoIcon } from "./memoIcons";

interface MemoEditorProps {
  readonly listId: string;
  readonly group: WatchGroup;
  readonly root: RefObject<HTMLElement | null>;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}

export function MemoEditor({ listId, group, root, onRemove, onClose }: MemoEditorProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const [typed, setTyped] = useState(group.name);
  const [row] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return root.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(group.id)}"] [data-memo]`) ?? null;
    },
  }));
  const edit = (name: string, icon: string | undefined, color: string | undefined) =>
    useWatchlistStore.getState().editMemo(listId, group.id, { name, icon, color });
  return (
    <Popover anchor={row} follow role="dialog" aria-label="빈칸/메모 고치기" className="watch-memo-pop" onClose={onClose} onKeyDown={(e) => e.stopPropagation()}>
      <PopoverFrame
        head={{ title: "빈칸/메모", onClose }}
        footer={<button type="button" className="btn-ghost btn-sm" onClick={onRemove}>지우기</button>}
      >
        <input
          ref={input}
          type="text"
          className="ui-field watch-memo-input"
          aria-label="메모 글자"
          placeholder="메모 (비우면 빈칸)"
          maxLength={MAX_WATCH_MEMO}
          autoComplete="off"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            edit(e.target.value, group.icon, group.color);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            onClose();
          }}
        />
        <PopGroup label="배경색" className="watch-memo-group">
          <div className="watch-memo-colors">
            <button type="button" aria-pressed={group.color === undefined} onClick={() => edit(typed, group.icon, undefined)}>없음</button>
            {MEMO_COLOR_NAMES.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={MEMO_COLORS[color]}
                title={MEMO_COLORS[color]}
                aria-pressed={group.color === color}
                style={{ "--watch-memo-swatch": memoColorToken(color) } as CSSProperties}
                onClick={() => edit(typed, group.icon, color)}
              />
            ))}
          </div>
        </PopGroup>
        <PopGroup label="아이콘" className="watch-memo-group">
          <div className="watch-memo-icons">
            <button type="button" aria-pressed={group.icon === undefined} onClick={() => edit(typed, undefined, group.color)}>없음</button>
            {MEMO_ICON_NAMES.map((icon) => (
              <button key={icon} type="button" aria-label={MEMO_ICONS[icon].label} title={MEMO_ICONS[icon].label} aria-pressed={group.icon === icon} onClick={() => edit(typed, icon, group.color)}>
                <MemoIcon icon={icon} />
              </button>
            ))}
          </div>
        </PopGroup>
      </PopoverFrame>
    </Popover>
  );
}
