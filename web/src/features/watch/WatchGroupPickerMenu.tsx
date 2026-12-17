import { type CSSProperties, type RefObject, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { MAX_WATCH_GROUPS, MAX_WATCH_MEMO } from "../../lib/watchlist";
import { useWatchlist } from "../../stores/watchlist";
import { CloseIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { MEMO_LIMIT } from "./memoActions";
import { MemoIcon } from "./memoIcons";
import { useWatchGroupLabels } from "./useWatchGroupLabels";
import {
  createWatchGroupWithSymbol,
  removeSymbolFromWatchlist,
  toggleWatchGroup,
} from "./membershipActions";

export function symbolMembershipHint(list: Watchlist, code: SymbolCode): string {
  const groups = list.groups.filter((g) => g.symbols.includes(code));
  if (groups.length === 0) return "▸";
  const first = groups[0]!.name || "넣음";
  return groups.length === 1 ? `${first} ▸` : `${first} 외 ${groups.length - 1} ▸`;
}

function PickerHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  return (
    <div className="flex flex-none items-center gap-1 px-1 pb-1 pt-0.5">
      {onBack && (
        <button
          type="button"
          aria-label="뒤로"
          onClick={onBack}
          className="grid h-6 w-6 flex-none place-items-center rounded-s text-m text-text-2 hover:bg-[var(--hover)] hover:text-text focus-visible:bg-[var(--hover)] focus-visible:text-text phone:h-9 phone:w-9"
        >
          ‹
        </button>
      )}
      <span className="min-w-0 flex-1 truncate px-1 text-xs font-[600] text-text-2">{title}</span>
    </div>
  );
}

interface WatchGroupPickerProps {
  code: SymbolCode;
  name: string;
  label: string;
  root: RefObject<HTMLElement | null>;
  focusTarget?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
  style?: CSSProperties;
  className?: string;
  onBack?(): void;
  onClose(restoreFocus: boolean): void;
}

export function WatchGroupPickerMenu({
  code,
  name,
  label,
  root,
  focusTarget,
  restoreFocus,
  style,
  className,
  onBack,
  onClose,
}: WatchGroupPickerProps) {
  const list = useWatchlist();
  const labelOf = useWatchGroupLabels(list);
  const [typed, setTyped] = useState("");
  const trimmed = typed.trim();
  const needle = trimmed.toLocaleLowerCase();
  const matchedGroups = list.groups.filter((g) => labelOf(g).toLocaleLowerCase().includes(needle));
  const membershipCount = list.groups.filter((g) => g.symbols.includes(code)).length;
  const inList = list.symbols.includes(code);
  const offersNewGroup = trimmed !== "" && !list.groups.some((g) => g.name === trimmed);
  const tooLong = [...trimmed].length > MAX_WATCH_MEMO ? `메모는 ${MAX_WATCH_MEMO}자까지입니다` : null;
  const problem = offersNewGroup ? (list.groups.length >= MAX_WATCH_GROUPS ? MEMO_LIMIT : tooLong) : null;

  const createAndAdd = () => {
    if (problem !== null) return;
    if (createWatchGroupWithSymbol(list.id, trimmed, code, name)) setTyped("");
  };

  const items: MenuItem[] = [
    ...matchedGroups.map((g): MenuItem => {
      const included = g.symbols.includes(code);
      const isLastChecked = included && membershipCount === 1;
      return {
        kind: "check",
        label: labelOf(g),
        icon: g.icon === undefined ? undefined : <MemoIcon icon={g.icon} />,
        value: g.id,
        hint: isLastChecked ? "끄면 관심종목에서 빠짐" : `${g.symbols.length}`,
        checked: included,
        onSelect: () => toggleWatchGroup(list.id, g.id, code, name),
      };
    }),
    ...(offersNewGroup ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${trimmed}' 메모 만들고 넣기`,
        disabled: problem !== null,
        hint: problem ?? undefined,
        keepOpen: true,
        onSelect: createAndAdd,
      } satisfies MenuItem,
    ] : []),
    ...(inList && trimmed === "" ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <CloseIcon />,
        label: "관심종목에서 완전히 빼기",
        danger: true,
        keepOpen: true,
        onSelect: () => removeSymbolFromWatchlist(list.id, code, name),
      } satisfies MenuItem,
    ] : []),
  ];

  return (
    <Menu
      label={label}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      style={{ ...style, minWidth: Math.max(248, Number(style?.minWidth) || 0) }}
      className={`max-h-[min(64dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto ${className ?? ""}`}
      header={
        <PickerHeader title={`${name} · 넣을 곳`} onBack={onBack} />
      }
      filter={{ label: "넣을 곳 찾기", placeholder: "찾기 또는 새 메모", value: typed, onChange: setTyped }}
      items={items}
      onClose={onClose}
    />
  );
}
