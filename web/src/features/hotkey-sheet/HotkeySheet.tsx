import { Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import type { HelpRow } from "../../chart/drawings/gestures";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon, SearchIcon } from "../../ui/icons";
import { CategoryNav } from "../overlay/CategoryNav";
import { useCategoryScroll } from "../overlay/categoryScroll";
import { EmptyState } from "../overlay/State";
import { Kbd } from "../ui/Kbd";
import { GESTURE_GROUP_LABEL, gestureSheetSections, keyParts, SHEET_GROUP_LABEL, SHEET_GROUPS, sheetSections, type SheetRow, type SheetSection } from "./sheetRows";
import "./hotkey-sheet.css";

export function HotkeySheet() {
  const dialog = useSelectionStore((s) => s.dialog);
  return dialog?.kind === "hotkey-sheet" ? <HotkeySheetBody start={SHEET_GROUP_LABEL[dialog.group ?? "find"]} /> : null;
}

const CATEGORIES = [...SHEET_GROUPS.slice(0, -1).map((group) => SHEET_GROUP_LABEL[group]), GESTURE_GROUP_LABEL, SHEET_GROUP_LABEL.backtest];

function HotkeySheetBody({ start }: { start: string }) {
  const close = useSelectionStore((s) => s.closeDialog);
  const openSystemSettings = useSelectionStore((s) => s.openSystemSettings);
  const keys = useActionKeys();
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const scroll = useCategoryScroll(start);
  const titleId = useId();
  const sections = sheetSections(keys, query);
  const gestures = gestureSheetSections(query);
  const found = new Set([...sections.map((section) => section.label), ...(gestures.length > 0 ? [GESTURE_GROUP_LABEL] : [])]);
  useLayoutEffect(() => scroll.scrollToCategory(start, "instant"), []);

  const type = (next: string) => {
    scroll.releaseJump();
    setQuery(next);
    if (scroll.list.current) scroll.list.current.scrollTop = 0;
    const first = sheetSections(keys, next)[0]?.label;
    scroll.setCategory(first ?? (gestureSheetSections(next).length > 0 ? GESTURE_GROUP_LABEL : start));
  };
  const keyGroup = (section: SheetSection) => <section key={section.group} aria-label={section.label} data-category={section.label} className="hk-sheet-group">
    <h3 className="drop-list-label">{section.label}</h3>
    <ul>{section.rows.map((row) => <SheetLine key={row.id} row={row} />)}</ul>
  </section>;
  return <DialogFrame solid labelledBy={titleId} onClose={close} panelClassName="cat-dialog" width="h-[min(560px,80dvh)] w-[min(640px,calc(100vw-32px))] phone:h-[85dvh]">
    <h2 id={titleId} className="sr-only">단축키</h2>
    <div className="drop-search-head">
      <label className="drop-search">
        <SearchIcon size={16} />
        <input ref={field} autoFocus value={query} onChange={(e) => type(e.target.value)} placeholder="동작이나 키로 찾기" aria-label="단축키 찾기" autoComplete="off" spellCheck={false} />
      </label>
      <button type="button" className="btn" onClick={() => openSystemSettings({ at: "menu", menu: "hotkeys" })}>바꾸기</button>
      <button type="button" aria-label="단축키 판 닫기" className="icon-btn phone:h-11 phone:w-11" onClick={close}><CloseIcon /></button>
    </div>
    <div className="cat-dialog-body">
      <CategoryNav label="단축키 묶음" names={CATEGORIES} found={found} scroll={scroll} onJump={() => field.current?.focus({ preventScroll: true })} />
      <div ref={scroll.list} className="cat-dialog-list" {...scroll.follow}>
        {found.size === 0 && <EmptyState title="맞는 단축키가 없습니다">동작 이름이나 키로 다시 찾아 보세요.</EmptyState>}
        {sections.filter((section) => section.group !== "backtest").map(keyGroup)}
        {gestures.length > 0 && <div data-category={GESTURE_GROUP_LABEL}>
          {gestures.map((section) => <section key={section.label} aria-label={section.label} className="hk-sheet-group">
            <h3 className="drop-list-label">{section.label}</h3>
            <ul>{section.rows.map((row) => <GestureLine key={row.label} row={row} />)}</ul>
          </section>)}
        </div>}
        {sections.filter((section) => section.group === "backtest").map(keyGroup)}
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
        <span className="flex items-center gap-0.5">{keyParts(label).map((part, j) => <Kbd key={j}>{part}</Kbd>)}</span>
      </Fragment>)}
    </span>
  </li>;
}

function GestureLine({ row }: { row: HelpRow }) {
  return <li className="hk-sheet-line">
    <span className="min-w-0 text-text">{row.label}</span>
    <span className="hk-sheet-inputs">
      {row.inputs.map(({ mod, action }) => <span key={`${mod ?? ""}${action}`}>{mod !== null && <Kbd>{mod}</Kbd>}{action}</span>)}
    </span>
  </li>;
}
