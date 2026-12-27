import { type RefObject, useEffect, useRef, useState } from "react";
import type { MemoEffect } from "../../api/generated/MemoEffect";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { HexColor } from "../../lib/colors";
import {
  clampMemoOpacity,
  DEFAULT_MEMO_EFFECT,
  DEFAULT_MEMO_OPACITY,
  isMemoEffect,
  migrateMemoColor,
  migrateMemoIcon,
  readLastMemoStyle,
  writeLastMemoStyle,
} from "../../lib/memoStyle";
import { MAX_WATCH_MEMO, memoText } from "../../lib/watchlist";
import { rememberColor } from "../../persist/recentColors";
import { useThemeMode } from "../../persist/useThemeMode";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { MemoColorControls } from "./MemoColorControls";
import { MemoIconPicker, useMemoIconPickerState } from "./MemoIconPicker";
import { rememberMemoIcon } from "./memoIcons";
import { editMemo } from "./watchlistEdits";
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
  const [fallbackStyle, setFallbackStyle] = useState(() => readLastMemoStyle());
  const [row] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return root.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(group.id)}"] [data-memo]`) ?? null;
    },
  }));

  const mode = useThemeMode();
  const iconPicker = useMemoIconPickerState();

  const currentColor = migrateMemoColor(group.color);
  const currentIcon = migrateMemoIcon(group.icon);
  const currentOpacity = currentColor === undefined
    ? fallbackStyle.opacity
    : group.opacity === undefined
      ? DEFAULT_MEMO_OPACITY
      : clampMemoOpacity(group.opacity);
  const currentEffect: MemoEffect = currentColor === undefined
    ? fallbackStyle.effect
    : group.effect !== undefined && isMemoEffect(group.effect)
      ? group.effect
      : DEFAULT_MEMO_EFFECT;
  const currentIconTint = currentColor !== undefined && group.iconTint === true;

  const commit = (patch: {
    readonly name?: string;
    readonly icon?: string | undefined;
    readonly color?: HexColor | undefined;
    readonly opacity?: number | undefined;
    readonly effect?: MemoEffect | undefined;
    readonly iconTint?: boolean | undefined;
  }) => {
    editMemo(listId, group.id, {
      name: "name" in patch ? patch.name! : typed,
      icon: "icon" in patch ? patch.icon : currentIcon,
      color: "color" in patch ? patch.color : currentColor,
      ...("opacity" in patch ? { opacity: patch.opacity } : {}),
      ...("effect" in patch ? { effect: patch.effect } : {}),
      ...("iconTint" in patch ? { iconTint: patch.iconTint } : {}),
    });
  };

  const rememberStyle = (color: HexColor | null, opacity: number, effect: MemoEffect) => {
    const next = { color, opacity, effect };
    setFallbackStyle(next);
    writeLastMemoStyle(next);
  };

  const pickColor = (hex: HexColor | undefined) => {
    if (hex !== undefined) rememberColor(hex);
    commit({ color: hex, opacity: currentOpacity, effect: currentEffect });
    rememberStyle(hex ?? null, currentOpacity, currentEffect);
  };

  const changeOpacity = (nextOpacity: number) => {
    const clamped = clampMemoOpacity(nextOpacity);
    commit({ opacity: clamped, effect: currentEffect });
    rememberStyle(currentColor ?? null, clamped, currentEffect);
  };

  const pickEffect = (nextEffect: MemoEffect) => {
    commit({ opacity: currentOpacity, effect: nextEffect });
    rememberStyle(currentColor ?? null, currentOpacity, nextEffect);
  };

  const pickIcon = (name: string | undefined) => {
    if (name !== undefined) rememberMemoIcon(name);
    commit({ icon: name });
  };

  return (
    <Popover
      anchor={row}
      follow
      role="dialog"
      aria-label="빈칸/메모 고치기"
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
        head={{ title: "빈칸/메모", onClose }}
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
          placeholder="메모 (비우면 빈칸)"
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
