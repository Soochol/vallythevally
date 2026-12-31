import type { RefObject } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { HexColor } from "../../lib/colors";
import { shortcutOf } from "../../lib/hotkeys";
import { memoColorLabel, memoDotColor, migrateMemoColor, QUICK_MEMO_COLORS, readLastMemoStyle } from "../../lib/memoStyle";
import { useThemeMode } from "../../persist/useThemeMode";
import { useActionKeys } from "../../stores/ui";
import { TrashIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { editMemo, eraseMemo, insertMemoAboveMemo, insertMemoAtEnd, moveMemoGroupToTop, searchAboveMemo, searchAtEnd, topMemoOf } from "./watchlistEdits";
import { memoTitle } from "./MemoRow";
import type { WatchSpotMark } from "./watchMenuPreview";

export interface WatchSpotMenuState {
  readonly memoId: string | null;
  readonly cell: number;
  readonly x: number;
  readonly y: number;
}

interface WatchSpotMenuProps {
  readonly list: Watchlist;
  readonly memo: WatchGroup | null;
  readonly x: number;
  readonly y: number;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly className?: string;
  readonly onEdit: (id: string | null) => void;
  readonly onOverlay?: (memoId: string) => void;
  readonly onMark?: (mark: WatchSpotMark | null) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function WatchSpotMenu({ list, memo, x, y, root, focusTarget, className = "", onEdit, onOverlay, onMark, onClose }: WatchSpotMenuProps) {
  const removeKey = shortcutOf(useActionKeys(), "watchRemove");
  const mode = useThemeMode();
  const above = memo !== null;
  const insert: MenuItem = {
    kind: "choices",
    label: above ? "위에 넣기" : "맨 아래에 넣기",
    glyph: "plus",
    options: [
      { label: "종목", mark: "symbol", onSelect: () => (above ? searchAboveMemo(list, memo) : searchAtEnd(list)) },
      { label: "메모", mark: "memo", onSelect: () => onEdit(above ? insertMemoAboveMemo(list, memo.id) : insertMemoAtEnd(list)) },
    ],
  };
  const color = migrateMemoColor(memo?.color);
  const paint = (hex: HexColor | undefined) => {
    if (memo === null) return;
    const { name, icon, iconTint, opacity, effect } = memo;
    const last = readLastMemoStyle();
    editMemo(list.id, memo.id, { name, icon, color: hex, opacity: opacity ?? last.opacity, effect: effect ?? (memo.color === undefined ? last.effect : undefined), iconTint });
  };
  const items: MenuItem[] = memo === null
    ? [insert]
    : [
        {
          kind: "choices",
          label: "색",
          labelShown: false,
          options: [
            { label: "색 없음", swatch: null, checked: color === undefined, keepOpen: true, onSelect: () => paint(undefined) },
            ...QUICK_MEMO_COLORS.map((hex) => ({ label: memoColorLabel(hex) ?? hex, swatch: memoDotColor(hex, mode), checked: color === hex, keepOpen: true, onSelect: () => paint(hex) })),
          ],
        },
        { kind: "separator" },
        { kind: "action", label: "고치기", glyph: "pen", hint: "Enter", onSelect: () => onEdit(memo.id) },
        ...(onOverlay !== undefined && memo.symbols.length > 0 ? [{ kind: "action", label: "이 묶음만 겹쳐 보기", glyph: "chart", onSelect: () => onOverlay(memo.id) } satisfies MenuItem] : []),
        ...(topMemoOf(list)?.id === memo.id ? [] : [{ kind: "action", label: "묶음째 맨 위로", glyph: "toTop", mark: "groupTop", onSelect: () => moveMemoGroupToTop(list, memo) } satisfies MenuItem]),
        insert,
        { kind: "separator" },
        { kind: "action", label: "지우기", glyph: "trash", mark: "erase", icon: <TrashIcon />, hint: memo.symbols.length > 0 ? "종목은 남음" : removeKey, danger: true, onSelect: () => eraseMemo(list, memo) },
      ];
  return (
    <Menu
      label={memo === null ? "빈 자리 메뉴" : `${memoTitle(memo)} 메뉴`}
      items={items}
      contextHead={memo === null ? { title: list.name, aside: `${list.symbols.length}종목` } : { title: memo.name || memoTitle(memo), aside: `${memo.symbols.length}종목` }}
      root={root}
      focusTarget={focusTarget}
      style={{ left: x, top: y }}
      className={`overflow-auto ${className}`}
      onMark={onMark === undefined ? undefined : (mark) => onMark(mark as WatchSpotMark | null)}
      onClose={onClose}
    />
  );
}
