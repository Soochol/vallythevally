import { useLayoutEffect, useState } from "react";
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
import { rememberColor } from "../../persist/recentColors";
import { useWatchlistStore } from "../../stores/watchlist";
import { rememberMemoIcon } from "./memoIcons";
import { editMemo } from "./watchlistEdits";

export function useMemoDraft(listId: string, group: WatchGroup) {
  const [fallbackStyle, setFallbackStyle] = useState(() => readLastMemoStyle());
  useLayoutEffect(() => useWatchlistStore.getState().setDraftMemo(group.id), [group.id]);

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
      name: patch.name ?? group.name,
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

  return { currentColor, currentIcon, currentOpacity, currentEffect, currentIconTint, commit, pickColor, changeOpacity, pickEffect, pickIcon };
}
