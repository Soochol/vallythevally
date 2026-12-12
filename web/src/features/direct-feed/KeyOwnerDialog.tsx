import { useEffect, useId, useRef, useState } from "react";
import { installedDirectControls } from "../../feed/direct/controls";
import { readDirectEnabled } from "../../feed/direct/config";
import type { KeyOwner } from "../../feed/direct/keyOwner";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { DialogFrame } from "../../ui/DialogParts";
import { OWNER_CLOSE_ACTION, OWNER_KEEP_OFF_ACTION, OWNER_LATER_HINT, OWNER_TAKEOVER_ACTION, OWNER_TITLE, ownerText } from "../../vault-client/directFeedCopy";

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
  const dismiss = () => setQueue((rest) => rest.filter((id) => id !== current.id));
  const act = (run: (id: string) => void) => () => {
    run(current.id);
    dismiss();
  };

  return (
    <DialogFrame role="alertdialog" labelledBy={titleId} width="w-[min(460px,calc(100vw-32px))]" size="compact" onClose={dismiss}>
      <div className="ui-dialog-head">
        <h2 id={titleId} className="text-l font-semibold text-text">
          {OWNER_TITLE}
        </h2>
      </div>
      <div className="flex flex-col gap-2 px-4 py-4" data-testid="key-owner-dialog">
        <p className="text-s text-text-3">{current.alias}</p>
        <p className="text-m text-text">{ownerText(current.owner, current.ownerDetail)}</p>
        <p className="text-s text-text-2">{OWNER_LATER_HINT}</p>
      </div>
      <div className="ui-dialog-foot flex flex-wrap items-center gap-2">
        <button type="button" className="btn" onClick={dismiss}>
          {OWNER_CLOSE_ACTION}
        </button>
        <span className="flex-1" />
        <button type="button" className="btn" onClick={act((id) => installedDirectControls()?.keepOff(id))}>
          {OWNER_KEEP_OFF_ACTION}
        </button>
        <button autoFocus type="button" className="btn-primary" onClick={act((id) => installedDirectControls()?.takeover(id))}>
          {OWNER_TAKEOVER_ACTION}
        </button>
      </div>
    </DialogFrame>
  );
}
