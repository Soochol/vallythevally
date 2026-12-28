import { Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon, SearchIcon, WarningIcon } from "../../ui/icons";
import { CategoryNav } from "../overlay/CategoryNav";
import { useCategoryScroll } from "../overlay/categoryScroll";
import { EmptyState } from "../overlay/State";
import { cancelHotkeyRecording } from "../system-settings/hotkeyRecording";
import { hotkeyNoticeText, useHotkeyEditor } from "../system-settings/useHotkeyEditor";
import { Kbd } from "../ui/Kbd";
import { Segmented } from "../ui/Segmented";
import { keyParts, kindCounts, SHEET_GROUP_LABEL, SHEET_GROUPS, SHEET_KIND_LABEL, SHEET_KINDS, sheetSections, type SheetKind, type SheetRow } from "./sheetRows";
import "./hotkey-sheet.css";

export function HotkeySheet() {
  const dialog = useSelectionStore((s) => s.dialog);
  return dialog?.kind === "hotkey-sheet" ? <HotkeySheetBody start={SHEET_GROUP_LABEL[dialog.group ?? "anywhere"]} /> : null;
}

const CATEGORIES = SHEET_GROUPS.map((group) => SHEET_GROUP_LABEL[group]);

type KindFilter = SheetKind | "all";

function HotkeySheetBody({ start }: { start: string }) {
  const close = useSelectionStore((s) => s.closeDialog);
  const openSystemSettings = useSelectionStore((s) => s.openSystemSettings);
  const keys = useActionKeys();
  const editor = useHotkeyEditor();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<KindFilter>("all");
  const field = useRef<HTMLInputElement>(null);
  const scroll = useCategoryScroll(start);
  const titleId = useId();
  const wantedKind = filter === "all" ? null : filter;
  const sections = sheetSections(keys, query, wantedKind);
  const matching = sheetSections(keys, query);
  const counts = kindCounts(matching);
  const total = SHEET_KINDS.reduce((sum, kind) => sum + counts[kind], 0);
  const found = new Set(sections.map((section) => section.label));
  useLayoutEffect(() => scroll.scrollToCategory(start, "instant"), []);

  const showFrom = (nextQuery: string, nextFilter: KindFilter) => {
    editor.quit();
    scroll.releaseJump();
    if (scroll.list.current) scroll.list.current.scrollTop = 0;
    scroll.setCategory(sheetSections(keys, nextQuery, nextFilter === "all" ? null : nextFilter)[0]?.label ?? start);
  };
  const type = (next: string) => {
    setQuery(next);
    showFrom(next, filter);
  };
  const choose = (next: KindFilter) => {
    setFilter(next);
    showFrom(query, next);
  };
  const press = (row: SheetRow) => {
    if (row.actionId === undefined) return;
    const [first] = keys[row.actionId] ?? [];
    if (first === undefined) editor.record(row.actionId);
    else editor.replace(row.actionId, first);
  };
  const kindOptions = [{ value: "all" as const, label: `모두 ${total}` }, ...SHEET_KINDS.map((kind) => ({ value: kind, label: `${SHEET_KIND_LABEL[kind]} ${counts[kind]}` }))];

  return <DialogFrame solid labelledBy={titleId} onClose={() => { if (!cancelHotkeyRecording()) close(); }} panelClassName="cat-dialog" width="h-[min(640px,84dvh)] w-[min(760px,calc(100vw-32px))] phone:h-[85dvh]">
    <h2 id={titleId} className="sr-only">단축키</h2>
    <div className="drop-search-head">
      <label className="drop-search">
        <SearchIcon size={16} />
        <input ref={field} autoFocus value={query} onChange={(e) => type(e.target.value)} placeholder="동작이나 키로 찾기" aria-label="단축키 찾기" autoComplete="off" spellCheck={false} />
      </label>
      <button type="button" className="btn" onClick={() => openSystemSettings({ at: "menu", menu: "hotkeys" })}>설정에서 보기</button>
      <button type="button" aria-label="단축키 판 닫기" className="icon-btn phone:h-11 phone:w-11" onClick={close}><CloseIcon /></button>
    </div>
    <Segmented label="종류" options={kindOptions} value={filter} onChange={choose} size="sm" variant="bare" className="hk-sheet-kinds" />
    <div className="cat-dialog-body">
      <CategoryNav label="단축키 묶음" names={CATEGORIES} found={found} scroll={scroll} onJump={() => field.current?.focus({ preventScroll: true })} />
      <div ref={scroll.list} className="cat-dialog-list" {...scroll.follow}>
        {found.size === 0 && <EmptyState title="맞는 단축키가 없습니다">동작 이름이나 키로 다시 찾아 보세요.</EmptyState>}
        {sections.map((section) => <section key={section.group} aria-label={section.label} data-category={section.label} className="hk-sheet-group">
          <h3 className="drop-list-label">{section.label}</h3>
          <ul>{section.rows.map((row) => <SheetLine key={row.id} row={row} editor={editor} onPress={() => press(row)} />)}</ul>
        </section>)}
      </div>
    </div>
  </DialogFrame>;
}

function SheetLine({ row, editor, onPress }: { row: SheetRow; editor: ReturnType<typeof useHotkeyEditor>; onPress(): void }) {
  const recording = row.actionId !== undefined && editor.recordingId === row.actionId;
  const notice = row.actionId !== undefined && editor.notice?.actionId === row.actionId ? editor.notice : null;
  const verb = row.labels.length > 0 ? "바꾸기" : "키 넣기";
  return <li data-kind={row.kind}>
    <div className="hk-sheet-line">
      <span className="min-w-0 text-text">{row.name}</span>
      <span className="hk-sheet-keys">
        {row.labels.map((label, i) => <Fragment key={label}>
          {i > 0 && <span className="ui-pop-sub">또는</span>}
          <span className="flex items-center gap-0.5">{keyParts(label).map((part, j) => <Kbd key={j}>{part}</Kbd>)}</span>
        </Fragment>)}
        {row.inputs.length > 0 && <span className="hk-sheet-inputs">
          {row.inputs.map(({ mod, action }) => <span key={`${mod ?? ""}${action}`}>{mod !== null && <Kbd>{mod}</Kbd>}{action}</span>)}
        </span>}
        {row.kind === "find" && !recording && <span className="hk-sheet-note">찾기에서 실행</span>}
        {row.reason !== undefined && <span className="hk-sheet-note">{row.reason}</span>}
        {row.actionId !== undefined && <button type="button" className={recording ? "ui-chip hk-sheet-recording" : "btn-ghost btn-sm hk-sheet-edit"} aria-label={`${row.name} ${verb}`} aria-pressed={recording} onClick={onPress}>
          {recording ? "키를 누르세요 · Esc 취소" : verb}
        </button>}
      </span>
    </div>
    {notice !== null && <div role="status" data-tone="warning" className="ui-notice">
      <WarningIcon />
      <span className="ui-notice-text">{hotkeyNoticeText(notice)}</span>
      {notice.kind === "taken" && <>
        <button type="button" className="btn btn-sm" onClick={editor.clearNotice}>그대로 두기</button>
        <button type="button" className="btn-primary btn-sm" onClick={editor.takeOver}>여기로 옮기기</button>
      </>}
    </div>}
  </li>;
}
