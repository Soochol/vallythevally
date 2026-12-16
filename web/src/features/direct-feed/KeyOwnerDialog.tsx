import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { installedDirectControls } from "../../feed/direct/controls";
import { readDirectEnabled } from "../../feed/direct/config";
import type { KeyOwner } from "../../feed/direct/keyOwner";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { DialogFrame } from "../../ui/DialogParts";
import { OWNER_TITLE, ownerText } from "../../vault-client/directFeedCopy";
import { rovingTarget } from "../ui/roving";
import { OWNER_CHOICES, OWNER_GROUP_LABEL, type OwnerChoiceId } from "./keyOwnerCopy";
import "./key-owner.css";

export const ASKED_STORAGE = "tikk.keyOwnerAsked";

function loadAsked(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(ASKED_STORAGE) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function saveAsked(asked: ReadonlySet<string>): void {
  try {
    sessionStorage.setItem(ASKED_STORAGE, JSON.stringify([...asked]));
  } catch {
    return;
  }
}

const blocked = (owner: KeyOwner): boolean => owner === "elsewhere" || owner === "taken_over";

export function KeyOwnerDialog() {
  const enabled = readDirectEnabled();
  const keys = useKeyPresenceStore((state) => state.keys);
  const [queue, setQueue] = useState<readonly string[]>([]);
  const seen = useRef(new Map<string, KeyOwner>());
  const asked = useRef<Set<string> | null>(null);
  const titleId = useId();
  const group = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<{ readonly keyId: string; readonly choice: OwnerChoiceId } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    asked.current ??= loadAsked();
    const fresh: string[] = [];
    for (const key of keys) {
      const before = seen.current.get(key.id);
      seen.current.set(key.id, key.owner);
      if (before === key.owner || !blocked(key.owner) || asked.current.has(key.id)) continue;
      asked.current.add(key.id);
      fresh.push(key.id);
    }
    if (fresh.length === 0) return;
    saveAsked(asked.current);
    setQueue((current) => [...current, ...fresh]);
  }, [keys, enabled]);

  if (!enabled) return null;
  const current = queue.map((id) => keys.find((key) => key.id === id)).find((key) => key !== undefined && blocked(key.owner));
  if (!current) return null;
  const choice = chosen?.keyId === current.id ? chosen.choice : OWNER_CHOICES[0]!.id;
  const picked = OWNER_CHOICES.find((option) => option.id === choice)!;
  const dismiss = () => setQueue((rest) => rest.filter((id) => id !== current.id));
  const apply = () => {
    if (choice === "takeover") installedDirectControls()?.takeover(current.id);
    if (choice === "keepOff") installedDirectControls()?.keepOff(current.id);
    dismiss();
  };
  const onChoiceKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const index = OWNER_CHOICES.findIndex((option) => option.id === choice);
    const target = rovingTarget(OWNER_CHOICES.map(() => false), index, event.key);
    if (target === null) return;
    event.preventDefault();
    (group.current?.children[target] as HTMLElement | undefined)?.focus();
    setChosen({ keyId: current.id, choice: OWNER_CHOICES[target]!.id });
  };

  return (
    <DialogFrame key={current.id} role="alertdialog" labelledBy={titleId} width="w-[min(420px,calc(100vw-32px))]" size="compact" onClose={dismiss}>
      <div className="ui-confirm" data-testid="key-owner-dialog">
        <h2 id={titleId} className="ui-confirm-title">{OWNER_TITLE}</h2>
        <div className="ui-confirm-body">
          <p className="owner-alias">{current.alias}</p>
          <p>{ownerText(current.owner, current.ownerDetail)}</p>
          <div ref={group} role="radiogroup" aria-label={OWNER_GROUP_LABEL} className="owner-pick" onKeyDown={onChoiceKeyDown}>
            {OWNER_CHOICES.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={option.id === choice}
                aria-labelledby={`${titleId}-${option.id}`}
                aria-describedby={`${titleId}-${option.id}-effect`}
                tabIndex={option.id === choice ? 0 : -1}
                className="owner-choice"
                onClick={() => setChosen({ keyId: current.id, choice: option.id })}
              >
                <b id={`${titleId}-${option.id}`}>{option.label}</b>
                <small id={`${titleId}-${option.id}-effect`}>{option.effect}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="ui-confirm-actions">
          <button type="button" className="btn-primary" onClick={apply}>{picked.label}</button>
        </div>
      </div>
    </DialogFrame>
  );
}
