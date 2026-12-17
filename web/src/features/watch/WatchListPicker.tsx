import { useEffect, useId, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { WindowId } from "../../layout/kinds";
import { cellOfList } from "../../layout/windows/watchGrid";
import { listById } from "../../stores/watchlist";
import { MAX_WATCHLIST_NAME, MAX_WATCHLISTS, validateWatchlistName } from "../../lib/watchlist";
import { ChevronIcon, PenIcon, PlusIcon, TrashIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { Menu, type MenuItem } from "../menu/Menu";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { createWatchlistInCell, deleteWatchlist, renameWatchlist } from "./listActions";
import { assignWatchCell } from "./watchGridActions";

type NameTarget =
  | { readonly kind: "create" }
  | { readonly kind: "rename"; readonly id: string; readonly current: string };

type PickerMode =
  | { readonly kind: "closed" }
  | { readonly kind: "menu" }
  | { readonly kind: "name"; readonly target: NameTarget; readonly value: string; readonly error: string | null };

const CLOSED: PickerMode = { kind: "closed" };

function nameErrorText(reason: "empty" | "too_long" | "duplicate" | "limit" | "missing"): string {
  switch (reason) {
    case "empty":
      return "목록 이름을 입력하세요";
    case "too_long":
      return `목록 이름은 ${MAX_WATCHLIST_NAME}자까지입니다`;
    case "duplicate":
      return "같은 이름의 목록이 이미 있습니다";
    case "limit":
      return `목록은 최대 ${MAX_WATCHLISTS}개까지입니다`;
    case "missing":
      return "목록을 찾을 수 없습니다";
  }
}

interface WatchListPickerProps {
  readonly windowId: WindowId;
  readonly cellIndex: number;
  readonly lists: readonly Watchlist[];
  readonly slots: readonly (string | null)[];
  readonly inWindowHead?: boolean;
  readonly createToken?: number;
}

export function WatchListPicker({ windowId, cellIndex, lists, slots, inWindowHead = false, createToken = 0 }: WatchListPickerProps) {
  const [mode, setMode] = useState<PickerMode>(CLOSED);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const lastCreateToken = useRef(createToken);

  useEffect(() => {
    if (createToken === lastCreateToken.current) return;
    lastCreateToken.current = createToken;
    if (createToken > 0 && lists.length < MAX_WATCHLISTS) {
      setMode({ kind: "name", target: { kind: "create" }, value: "", error: null });
    }
  }, [createToken, lists.length]);

  useEffect(() => {
    if (mode.kind !== "name") return;
    const field = input.current;
    field?.focus({ preventScroll: true });
    field?.select();
  }, [mode.kind]);

  const currentId = slots[cellIndex] ?? null;
  const currentList = currentId === null ? null : (listById(lists, currentId) ?? null);
  const knownIds = lists.map((list) => list.id);
  const atLimit = lists.length >= MAX_WATCHLISTS;
  const open = mode.kind !== "closed";
  const label = currentList === null ? "목록 고르기" : currentList.name;

  const closeAndFocusTrigger = () => {
    setMode(CLOSED);
    trigger.current?.focus({ preventScroll: true });
  };

  const submitName = () => {
    if (mode.kind !== "name") return;
    const excludeId = mode.target.kind === "rename" ? mode.target.id : undefined;
    const checked = validateWatchlistName(lists, mode.value, excludeId);
    if (!checked.ok) {
      setMode({ ...mode, error: nameErrorText(checked.reason) });
      input.current?.focus({ preventScroll: true });
      return;
    }
    const result = mode.target.kind === "create"
      ? createWatchlistInCell(windowId, cellIndex, checked.name)
      : renameWatchlist(mode.target.id, checked.name);
    if (!result.ok) {
      setMode({ ...mode, error: nameErrorText(result.reason) });
      input.current?.focus({ preventScroll: true });
      return;
    }
    closeAndFocusTrigger();
  };

  const items: MenuItem[] = [
    ...lists.map((list): MenuItem => {
      const at = cellOfList(slots, slots.length, list.id);
      const inOtherCell = at !== null && at !== cellIndex;
      return {
        kind: "radio",
        label: list.name,
        value: list.id,
        checked: at === cellIndex,
        hint: inOtherCell ? `칸 ${at + 1} · 자리 바꿈` : `${list.symbols.length}종목`,
        onSelect: () => assignWatchCell(windowId, cellIndex, list.id, knownIds),
      };
    }),
    { kind: "separator" },
    {
      kind: "action",
      label: "새 목록…",
      icon: <PlusIcon size={14} />,
      disabled: atLimit,
      hint: atLimit ? `최대 ${MAX_WATCHLISTS}개` : undefined,
      keepOpen: true,
      onSelect: () => setMode({ kind: "name", target: { kind: "create" }, value: "", error: null }),
    },
    ...(currentList === null ? [] : [
      {
        kind: "action",
        label: "이름 바꾸기…",
        icon: <PenIcon size={14} />,
        keepOpen: true,
        onSelect: () => setMode({ kind: "name", target: { kind: "rename", id: currentList.id, current: currentList.name }, value: currentList.name, error: null }),
      } satisfies MenuItem,
      {
        kind: "action",
        label: "목록 지우기",
        icon: <TrashIcon size={14} />,
        danger: true,
        disabled: lists.length <= 1,
        hint: lists.length <= 1 ? "마지막 목록" : undefined,
        onSelect: () => deleteWatchlist(currentList.id),
      } satisfies MenuItem,
    ]),
  ];

  const isCreate = mode.kind === "name" && mode.target.kind === "create";

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        data-watch-list-picker={cellIndex}
        data-head={inWindowHead ? "" : undefined}
        className="watch-list-picker"
        onClick={() => setMode((was) => (was.kind === "closed" ? { kind: "menu" } : CLOSED))}
      >
        <span className="truncate">{label}</span>
        <span className="watch-list-picker-chevron">
          <ChevronIcon size={10} />
        </span>
      </button>
      {mode.kind === "menu" && (
        <Menu
          label="관심종목 목록"
          items={items}
          root={trigger}
          focusTarget={trigger}
          placement="bottom"
          onClose={() => setMode(CLOSED)}
        />
      )}
      {mode.kind === "name" && (
        <Popover
          anchor={trigger}
          focusTarget={trigger}
          follow
          solid
          role="dialog"
          aria-label={isCreate ? "새 목록 만들기" : "목록 이름 바꾸기"}
          className="watch-list-name-pop"
          onClose={() => setMode(CLOSED)}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <PopoverFrame
            head={{ title: isCreate ? "새 목록" : "이름 바꾸기", onClose: closeAndFocusTrigger }}
            footer={(
              <div className="watch-list-name-actions">
                <button type="button" className="btn-ghost btn-sm" onClick={closeAndFocusTrigger}>취소</button>
                <button type="button" className="btn-primary btn-sm" onClick={submitName}>{isCreate ? "만들기" : "저장"}</button>
              </div>
            )}
          >
            <input
              ref={input}
              type="text"
              className="ui-field watch-memo-input"
              aria-label="목록 이름"
              aria-invalid={mode.error !== null || undefined}
              aria-describedby={mode.error !== null ? errorId : undefined}
              placeholder={isCreate ? `목록 ${lists.length + 1}` : undefined}
              maxLength={MAX_WATCHLIST_NAME}
              autoComplete="off"
              value={mode.value}
              onChange={(e) => setMode({ ...mode, value: e.target.value, error: null })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                submitName();
              }}
            />
            {mode.error !== null && (
              <p id={errorId} role="alert" className="watch-list-name-error">{mode.error}</p>
            )}
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
