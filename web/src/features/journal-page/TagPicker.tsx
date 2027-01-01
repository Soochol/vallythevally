import { type KeyboardEvent, useRef, useState } from "react";
import { Menu } from "../menu/Menu";
import { addTag, MAX_TAG_NAME_CHARS, MAX_TAGS_ON_TRADE, removeTag, renameTag, useJournalTags } from "./journalTags";

interface Props {
  readonly picked: readonly string[];
  readonly onToggle: (key: string) => void;
}

interface TagMenu {
  readonly key: string;
  readonly x: number;
  readonly y: number;
}

function TagNameInput({ label, start, onSave, onClose }: {
  readonly label: string;
  readonly start: string;
  readonly onSave: (name: string) => boolean;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState(start);
  const [refused, setRefused] = useState(false);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (onSave(name)) onClose();
      else setRefused(true);
    }
  };
  return (
    <input
      autoFocus
      className="ui-field jrn-tag-name"
      aria-label={label}
      aria-invalid={refused}
      title={refused ? "비었거나 이미 있는 이름입니다" : undefined}
      placeholder="태그 이름"
      maxLength={MAX_TAG_NAME_CHARS}
      value={name}
      onChange={(event) => {
        setRefused(false);
        setName(event.target.value);
      }}
      onFocus={(event) => event.target.select()}
      onKeyDown={onKeyDown}
      onBlur={onClose}
    />
  );
}

export function TagPicker({ picked, onToggle }: Props) {
  const { shown, nameOf } = useJournalTags();
  const root = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<TagMenu | null>(null);
  const full = picked.length >= MAX_TAGS_ON_TRADE;

  const addAndPick = (name: string): boolean => {
    const key = addTag(name);
    if (key === null) return false;
    if (!picked.includes(key)) onToggle(key);
    return true;
  };

  return (
    <div ref={root} className="jrn-memo-tags" role="group" aria-label="태그">
      {shown.map(({ key, name }) =>
        renaming === key ? (
          <TagNameInput key={key} label={`#${name} 이름 바꾸기`} start={name} onSave={(next) => renameTag(key, next)} onClose={() => setRenaming(null)} />
        ) : (
          <button
            key={key}
            type="button"
            className="ui-chip jrn-m-tag"
            data-size="xs"
            aria-pressed={picked.includes(key)}
            disabled={full && !picked.includes(key)}
            onClick={() => onToggle(key)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({ key, x: event.clientX, y: event.clientY });
            }}
          >
            {`#${name}`}
          </button>
        ),
      )}
      {adding ? (
        <TagNameInput label="새 태그 이름" start="" onSave={addAndPick} onClose={() => setAdding(false)} />
      ) : (
        <button type="button" className="ui-chip jrn-m-tag" data-size="xs" data-testid="journal-tag-add" aria-label="태그 만들기" title="태그 만들기" disabled={full} onClick={() => setAdding(true)}>＋</button>
      )}
      {menu !== null && (
        <Menu
          label={`#${nameOf(menu.key)} 태그`}
          contextHead={{ title: `#${nameOf(menu.key)}` }}
          root={root}
          restoreFocus={false}
          style={{ left: menu.x, top: menu.y }}
          items={[
            { kind: "action", label: "이름 바꾸기", onSelect: () => setRenaming(menu.key) },
            { kind: "action", label: "지우기", danger: true, onSelect: () => removeTag(menu.key) },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
