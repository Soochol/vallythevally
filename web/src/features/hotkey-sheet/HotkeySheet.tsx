import { Fragment, useId, useState } from "react";
import type { HelpRow } from "../../chart/drawings/gestures";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon, SearchIcon } from "../../ui/icons";
import { EmptyState } from "../overlay/State";
import { Kbd } from "../ui/Kbd";
import { gestureSheetSections, keyParts, sheetSections, type SheetRow } from "./sheetRows";
import "./hotkey-sheet.css";

export function HotkeySheet() {
  const shown = useSelectionStore((s) => s.dialog?.kind === "hotkey-sheet");
  return shown ? <HotkeySheetBody /> : null;
}

function HotkeySheetBody() {
  const close = useSelectionStore((s) => s.closeDialog);
  const openSystemSettings = useSelectionStore((s) => s.openSystemSettings);
  const keys = useActionKeys();
  const [query, setQuery] = useState("");
  const titleId = useId();
  const sections = sheetSections(keys, query);
  const gestures = gestureSheetSections(query);
  return <DialogFrame solid labelledBy={titleId} onClose={close} width="h-[min(640px,80dvh)] w-[min(720px,calc(100vw-32px))] phone:h-[85dvh]">
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-3 px-4 py-3">
        <h2 id={titleId} className="text-l font-semibold">단축키</h2>
        <label className="flex min-w-0 flex-1 items-center gap-2 text-text-3">
          <SearchIcon size={16} />
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="동작이나 키로 찾기" aria-label="단축키 찾기" autoComplete="off" spellCheck={false}
            className="min-h-[var(--ctl-s)] min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-3" />
        </label>
        <button type="button" className="btn" onClick={() => openSystemSettings({ at: "menu", menu: "hotkeys" })}>바꾸기</button>
        <button type="button" aria-label="단축키 판 닫기" className="icon-btn phone:h-11 phone:w-11" onClick={close}><CloseIcon /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {sections.length + gestures.length === 0 ? <EmptyState title="맞는 단축키가 없습니다">동작 이름이나 키로 다시 찾아 보세요.</EmptyState> : <div className="hk-sheet-groups">
          {sections.map((section) => <section key={section.group} aria-label={section.label} className="hk-sheet-group">
            <h3>{section.label}</h3>
            <ul>{section.rows.map((row) => <SheetLine key={row.id} row={row} />)}</ul>
          </section>)}
          {gestures.map((section) => <section key={section.label} aria-label={section.label} className="hk-sheet-group">
            <h3>{section.label}</h3>
            <ul>{section.rows.map((row) => <GestureLine key={row.label} row={row} />)}</ul>
          </section>)}
        </div>}
      </div>
    </div>
  </DialogFrame>;
}

function SheetLine({ row }: { row: SheetRow }) {
  return <li className="hk-sheet-line">
    <span className="min-w-0 text-text">{row.name}</span>
    <span className="hk-sheet-keys">
      {row.labels.map((label, i) => <Fragment key={label}>
        {i > 0 && <span className="ui-pop-sub">또는</span>}
        <span className="flex items-center gap-0.5">{keyParts(label).map((part, j) => <Kbd key={j} variant="box">{part}</Kbd>)}</span>
      </Fragment>)}
    </span>
  </li>;
}

function GestureLine({ row }: { row: HelpRow }) {
  return <li className="hk-sheet-line">
    <span className="min-w-0 text-text">{row.label}</span>
    <span className="hk-sheet-inputs">
      {row.inputs.map(({ mod, action }) => <span key={`${mod ?? ""}${action}`}>{mod !== null && <Kbd variant="box">{mod}</Kbd>}{action}</span>)}
    </span>
  </li>;
}
