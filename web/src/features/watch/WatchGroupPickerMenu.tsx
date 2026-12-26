import { type CSSProperties, type RefObject, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { newWatchlistOffer } from "../../lib/watchlist";
import { useWatchlists } from "../../stores/watchlist";
import { useLayerEscape } from "../../ui/Popover";
import { Menu, type MenuItem } from "../menu/Menu";

function PickerHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  return (
    <div className="flex flex-none items-center gap-1 px-1 pb-1 pt-0.5">
      {onBack && (
        <button
          type="button"
          aria-label="뒤로"
          onClick={onBack}
          className="grid h-6 w-6 flex-none place-items-center rounded-s text-m text-text-2 hover:bg-[var(--hover)] hover:text-text focus-visible:bg-[var(--hover)] focus-visible:text-text phone:h-11 phone:w-11"
        >
          ‹
        </button>
      )}
      <span className="min-w-0 flex-1 truncate px-1 text-xs font-[600] text-text-2">{title}</span>
    </div>
  );
}

function PickerEscapeBack({ onBack }: { onBack: () => void }) {
  useLayerEscape(true, () => {
    onBack();
  });
  return null;
}

export interface WatchListPickerState {
  readonly lists: readonly Watchlist[];
  readonly matchedLists: readonly Watchlist[];
  readonly trimmed: string;
  readonly offer: ReturnType<typeof newWatchlistOffer>;
  readonly clearTyped: () => void;
}

interface WatchListPickerMenuProps {
  readonly label: string;
  readonly title: string;
  readonly filterLabel: string;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget?: RefObject<HTMLElement | null>;
  readonly restoreFocus?: boolean;
  readonly style?: CSSProperties;
  readonly className?: string;
  readonly escapeBack?: boolean;
  readonly onBack?: () => void;
  readonly onClose: (restoreFocus: boolean) => void;
  readonly buildItems: (state: WatchListPickerState) => readonly MenuItem[];
}

export function WatchListPickerMenu({
  label,
  title,
  filterLabel,
  root,
  focusTarget,
  restoreFocus,
  style,
  className,
  escapeBack,
  onBack,
  onClose,
  buildItems,
}: WatchListPickerMenuProps) {
  const lists = useWatchlists();
  const [typed, setTyped] = useState("");
  const trimmed = typed.trim();
  const needle = trimmed.toLocaleLowerCase();
  const matchedLists = lists.filter((list) => list.name.toLocaleLowerCase().includes(needle));
  const offer = newWatchlistOffer(lists, trimmed);
  const items = buildItems({ lists, matchedLists, trimmed, offer, clearTyped: () => setTyped("") });

  return (
    <Menu
      label={label}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      style={{ ...style, minWidth: Math.max(248, Number(style?.minWidth) || 0) }}
      className={`max-h-[min(64dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto ${className ?? ""}`}
      header={<PickerHeader title={title} onBack={onBack} />}
      filter={{ label: filterLabel, placeholder: "찾기 또는 새 목록", value: typed, onChange: setTyped }}
      items={items}
      onClose={onClose}
    >
      {escapeBack && onBack ? <PickerEscapeBack onBack={onBack} /> : null}
    </Menu>
  );
}
