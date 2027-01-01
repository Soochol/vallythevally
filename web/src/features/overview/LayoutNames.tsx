import { useMemo } from "react";
import { readLayoutDraft } from "../../persist/unsaved";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { CopyIcon, PenIcon, TrashIcon } from "../../ui/icons";
import { useLayoutsStore } from "../layouts/controller";
import { layoutMenu, type LayoutNaming } from "../layouts/presentation";
import type { LayoutEntry } from "./layoutEntries";
import { LayoutNameForm } from "./LayoutNameForm";

function LayoutTools({ entry, current }: { readonly entry: LayoutEntry; readonly current: boolean }) {
  const saving = usePersistStore((s) => s.saves.layout.kind === "saving");
  const ready = usePersistStore((s) => s.phase.kind === "ready");
  const { layouts, phase } = useLayoutsStore();
  const locked = phase === "busy" || saving || !ready;
  const onlyOne = layouts.length <= 1;
  const duplicate = current ? { operation: "saveAs", label: "다른 이름으로 저장" } as const : { operation: "copy", label: "사본 만들기" } as const;
  return (
    <span className="ov-name-tools">
      <button type="button" className="ov-icon" aria-label="이름 바꾸기" title="이름 바꾸기" disabled={locked} onClick={() => layoutMenu.startNaming("rename", entry)}><PenIcon size={16} /></button>
      <button type="button" className="ov-icon" aria-label={duplicate.label} title={duplicate.label} disabled={locked} onClick={() => layoutMenu.startNaming(duplicate.operation, entry)}><CopyIcon size={16} /></button>
      <button type="button" className="ov-icon" aria-label="지우기" title={onlyOne ? "레이아웃은 하나 이상 있어야 합니다" : "이 레이아웃 지우기"} disabled={locked || onlyOne} onClick={() => { void layoutMenu.confirmDelete(entry); }}><TrashIcon size={16} /></button>
    </span>
  );
}

export function LayoutNames({ entries, pickedId, currentId, naming, onPick, onOpen }: {
  readonly entries: readonly LayoutEntry[];
  readonly pickedId: string;
  readonly currentId: string;
  readonly naming: LayoutNaming | null;
  readonly onPick: (id: string) => void;
  readonly onOpen: (entry: LayoutEntry) => void;
}) {
  const dirty = useLayoutStore((s) => s.dirty);
  const busy = useLayoutsStore((s) => s.phase === "busy");
  const draftIds = useMemo(() => new Set(entries.filter((entry) => readLayoutDraft(entry.id)?.dirty).map((entry) => entry.id)), [entries]);
  return (
    <div role="group" aria-label="레이아웃 목록" className="ov-names">
      {entries.map((entry) => {
        const current = entry.id === currentId;
        const picked = entry.id === pickedId;
        return (
          <div
            key={entry.id}
            className="ov-row"
            data-layout-card={entry.id}
            data-picked={picked ? "" : undefined}
            aria-current={current ? "true" : undefined}
            onPointerMove={() => { if (!picked) onPick(entry.id); }}
          >
            {naming?.target.id === entry.id ? <LayoutNameForm naming={naming} busy={busy} /> : (
              <>
                <button type="button" className="ov-name" title={entry.name} aria-disabled={(busy && !current) || undefined} onFocus={() => { if (!picked) onPick(entry.id); }} onClick={() => onOpen(entry)}>{entry.name}</button>
                {(current ? dirty : draftIds.has(entry.id)) && <span className="ov-local" role="img" aria-label="이 PC에만 저장됨" title="이 PC에만 저장됨" />}
                {current && <span className="ov-now">지금 화면</span>}
                {picked && <LayoutTools entry={entry} current={current} />}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
