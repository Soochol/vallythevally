import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { newWatchlistOffer, watchlistNameError } from "../../lib/watchlist";
import { useWatchlists } from "../../stores/watchlist";
import { PlusIcon } from "../../ui/icons";
import { useLayerEscape } from "../../ui/Popover";
import { Menu, type MenuItem } from "../menu/Menu";
import type { SubmenuSlot } from "../menu/submenu";

interface ListSubmenuProps {
  readonly label: string;
  readonly newListLabel: string;
  readonly slot: SubmenuSlot;
  readonly items: readonly MenuItem[];
  readonly onCreate: (name: string) => boolean;
  readonly onMark?: (mark: string | null) => void;
}

export function ListSubmenu({ label, newListLabel, slot, items, onCreate, onMark }: ListSubmenuProps) {
  const [naming, setNaming] = useState(false);
  const wasNaming = useRef(false);
  useEffect(() => {
    if (wasNaming.current && !naming) [...(slot.panelRef.current?.querySelectorAll<HTMLElement>("[data-menu-item]") ?? [])].at(-1)?.focus();
    wasNaming.current = naming;
  }, [naming, slot.panelRef]);
  return (
    <Menu
      label={label}
      root={slot.row}
      beside={slot}
      className="ui-submenu"
      onMark={onMark}
      items={[
        ...items,
        { kind: "separator" },
        ...(naming ? [] : [{ kind: "action", label: newListLabel, icon: <PlusIcon />, keepOpen: true, onSelect: () => setNaming(true) } satisfies MenuItem]),
      ]}
      onClose={slot.onClose}
    >
      {naming && <NewListField onCreate={onCreate} onDone={() => setNaming(false)} />}
    </Menu>
  );
}

export function NewListField({ initialName = "", onCreate, onDone }: { readonly initialName?: string; readonly onCreate: (name: string) => boolean; readonly onDone: () => void }) {
  const lists = useWatchlists();
  const [typed, setTyped] = useState(initialName);
  const input = useRef<HTMLInputElement>(null);
  const trimmed = typed.trim();
  const offer = newWatchlistOffer(lists, trimmed);
  const problem = offer?.ok === false ? offer.problem : offer === null && trimmed !== "" ? watchlistNameError("duplicate") : null;
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  useLayerEscape(true, onDone);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Tab") return;
    event.stopPropagation();
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !offer?.ok) return;
    event.preventDefault();
    if (onCreate(offer.name)) onDone();
  };
  return (
    <>
      <input
        ref={input}
        type="text"
        className="ui-menu-filter placeholder:text-text-3"
        aria-label="새 목록 이름"
        aria-invalid={problem !== null}
        placeholder="새 목록 이름"
        autoComplete="off"
        spellCheck={false}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {problem && <span role="alert" className="ui-menu-reason ui-submenu-problem">{problem}</span>}
    </>
  );
}
