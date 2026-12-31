import { type RefObject, useEffect, useRef, useState } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { MAX_WATCH_MEMO, memoText } from "../../lib/watchlist";
import { useThemeMode } from "../../persist/useThemeMode";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { MemoColorControls } from "./MemoColorControls";
import { MemoIconPicker, useMemoIconPickerState } from "./MemoIconPicker";
import { useMemoDraft } from "./useMemoDraft";
import "./watch.css";

interface MemoEditorProps {
  readonly listId: string;
  readonly group: WatchGroup;
  readonly root: RefObject<HTMLElement | null>;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}

const isArrowPagingIgnored = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLTextAreaElement ||
  (target instanceof Element && target.closest('[role="tab"]') !== null);

export function MemoEditor({ listId, group, root, onRemove, onClose }: MemoEditorProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const [typed, setTyped] = useState(group.name);
  const [shownName, setShownName] = useState(group.name);
  if (group.name !== shownName) {
    setShownName(group.name);
    if (memoText(typed) !== group.name) setTyped(group.name);
  }
  const [row] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return root.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(group.id)}"] [data-memo]`) ?? null;
    },
  }));

  const mode = useThemeMode();
  const iconPicker = useMemoIconPickerState();

  const { currentColor, currentIcon, currentOpacity, currentEffect, currentIconTint, commit, pickColor, changeOpacity, pickEffect, pickIcon } = useMemoDraft(listId, group);

  return (
    <Popover
      anchor={row}
      follow
      role="dialog"
      aria-label="메모 고치기"
      className="watch-memo-pop"
      onClose={onClose}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isArrowPagingIgnored(e.target)) return;
        if (e.key === "ArrowRight" && iconPicker.stepPage(1)) {
          e.preventDefault();
        } else if (e.key === "ArrowLeft" && iconPicker.stepPage(-1)) {
          e.preventDefault();
        }
      }}
    >
      <PopoverFrame
        head={{ title: "메모", onClose }}
        footer={
          <>
            <button type="button" className="btn-ghost btn-sm" onClick={onRemove}>지우기</button>
            <span className="watch-memo-foot-hint">← → 쪽 넘김</span>
          </>
        }
      >
        <input
          ref={input}
          type="text"
          className="ui-field watch-memo-input"
          aria-label="메모 글자"
          placeholder="메모"
          maxLength={MAX_WATCH_MEMO}
          autoComplete="off"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            commit({ name: e.target.value });
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            onClose();
          }}
        />
        <MemoColorControls
          color={currentColor}
          opacity={currentOpacity}
          effect={currentEffect}
          mode={mode}
          onPickColor={pickColor}
          onChangeOpacity={changeOpacity}
          onPickEffect={pickEffect}
        />
        <MemoIconPicker
          state={iconPicker}
          icon={currentIcon}
          iconTint={currentIconTint}
          hasColor={currentColor !== undefined}
          onPickIcon={pickIcon}
          onToggleIconTint={(checked) => commit({ iconTint: checked })}
        />
      </PopoverFrame>
    </Popover>
  );
}
