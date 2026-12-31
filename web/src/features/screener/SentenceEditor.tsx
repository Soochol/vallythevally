import { WindowHeadOr } from "../workspace/windowHeadSlot";
import { type KeyboardEvent, type ReactNode, type Ref, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { WindowId } from "../../layout/kinds";
import { runOf, shownResult, useScreenerStore } from "../../stores/screener";
import { isTypingTarget } from "../../lib/typingTarget";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { SCREENER_QUICK_PRESETS, type ScreenerQuickPreset } from "../../lib/screener";
import type { MenuItem } from "../menu/Menu";
import { BacktestIcon, ChevronIcon, CloseIcon, PenIcon, Icon, DRAWING_ICONS, PlusIcon, CopyIcon } from "../../ui/icons";
import { ScreenerMenu } from "./ScreenerMenu";
import { useOpenInBacktest } from "../backtest-page/fromScreen/incoming";
import { pathOfPage } from "../page-rail/pages";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { DeferredSentenceFields } from "./DeferredSentenceFields";
import { checkPastDraft } from "./pastEligibility";
import { hasCustomConditions, screenHold } from "../../lib/customCondition";
import { useCustomContext } from "./customContext";
import { dropPendingOpen } from "./resultActions";
import { type ChosenScreen, FIX_INVALID, type ScreenEditing, type ScreenEntry } from "./screenEditing";
import { removeChosen } from "./useScreenEditing";
import { draftOf, type ScreenDraft } from "../screen-dialog/screenForm";
import { type LineCode, useConditionCode } from "./useConditionCode";

export function EditConditionsButton({ count, expanded, onClick, ref }: { count: number; expanded?: boolean; onClick(): void; ref?: Ref<HTMLButtonElement> }) {
  return <button ref={ref} type="button" aria-haspopup="dialog" aria-expanded={expanded} aria-label={`조건 ${count}개 편집`} title="조건 고치기" className="btn btn-sm flex flex-none first:ml-[calc(var(--s0)*-3)] items-center gap-1 aria-expanded:text-text phone:h-11 phone:min-w-11" onClick={onClick}><PenIcon size={12} />조건 {count}개</button>;
}

const BLOCKED_HINT = "자료가 준비되면 저절로 찾습니다";
const CHOOSER = "조건식 고르기";
const foundHint = (result: ScreenerResult | null) => (result === null ? undefined : `${result.rows.length.toLocaleString("ko-KR")}종목`);

interface EditorProps {
  windowId?: WindowId | null;
  screenEditing: ScreenEditing;
  chosen: ChosenScreen;
  entries: readonly ScreenEntry[];
  blocked: boolean;
  blockedHint: boolean;
  pastMode?: boolean;
  belowHead?: ReactNode;
  rows?(code: LineCode | undefined): ReactNode;
  panelItems: readonly MenuItem[];
  summary: ReactNode;
  tools: ReactNode;
  editing: boolean;
  onEditingChange(editing: boolean): void;
  dock?: HTMLElement | null;
  onRun(): void;
}

export function SentenceEditor({ windowId, screenEditing, chosen, entries, blocked, blockedHint, pastMode = false, belowHead, rows, panelItems, summary, tools, editing, onEditingChange, dock, onRun }: EditorProps) {
  const section = useRef<HTMLElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const renameOpener = useRef<HTMLElement | null>(null);
  const chooser = useRef<HTMLFieldSetElement>(null);
  const [rename, setRename] = useState<string | null>(null);
  const { draft, runnable: checked, saving: busy, canSave, nameError, alerts, flagged } = chosen;
  const { shelf } = useCustomContext(entries.some((entry) => hasCustomConditions(entry.source)) ? "used" : "none");
  const runs = useScreenerStore((s) => s.runs);
  const code = useConditionCode(windowId ?? null, chosen.source.id);
  const navigate = useNavigate();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const backtest = useOpenInBacktest(() => navigate(pathOfPage("backtest")));
  const unsaved = chosen.dirty || !chosen.stored;
  const backtestItem: MenuItem = { kind: "action", label: "백테스트로 열기", icon: <BacktestIcon size={14} />, disabled: unsaved || backtest.pending, disabledReason: unsaved ? "저장한 뒤 열 수 있습니다" : undefined, onSelect: () => void backtest.open(chosen.source) };
  const refusal = backtest.refusal?.screenId === chosen.source.id ? backtest.refusal : null;
  const choose = (id: string) => { dropPendingOpen(); screenEditing.choose(id); };
  const change = (update: (draft: ScreenDraft) => ScreenDraft) => screenEditing.edit(update);
  const create = (copy = false) => { dropPendingOpen(); screenEditing.create(copy); onEditingChange(true); };
  const save = () => {
    void screenEditing.save();
    if (checked.ok) return;
    onEditingChange(true);
    requestAnimationFrame(() => section.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not([data-row-number])')?.focus());
  };
  const screenItems: MenuItem[] = [
    { kind: "action", label: "이름 바꾸기", onSelect: () => { renameOpener.current = chooser.current?.querySelector<HTMLElement>("button") ?? null; setRename(draft.name); } },
    { kind: "action", label: "복제", icon: <CopyIcon size={14} />, onSelect: () => create(true) },
    { kind: "action", label: "지우기", icon: <Icon path={DRAWING_ICONS.trash} size={14} />, danger: true, onSelect: () => void removeChosen(screenEditing, chosen) },
  ];
  const chooserItems: MenuItem[] = [
    ...entries.map((entry): MenuItem => ({ kind: "radio", label: entry.title, checked: entry.source.id === chosen.source.id, hint: screenHold(entry.source, shelf)?.kind === "broken" ? "찾지 않음" : foundHint(shownResult(runOf(runs, entry.source))), onSelect: () => choose(entry.source.id) })),
    { kind: "separator" },
    { kind: "action", label: "새 조건식", icon: <PlusIcon />, onSelect: () => create() },
    { kind: "separator" },
    { kind: "heading", label: chosen.title },
    ...(desktop ? [backtestItem] : []),
    ...screenItems,
    ...panelItems,
  ];
  const invalid = !checked.ok;
  const saveShown = !editing && chosen.dirty;
  return <section ref={section} aria-label="조건식 편집" className="flex-none border-b border-line-subtle">
    <div ref={head} data-chart-control data-save-shown={saveShown || undefined} className="flex h-[var(--win-head-h)] items-center gap-[var(--ctrl-gap-s)] pl-[var(--win-pad-xs)] pr-[var(--win-pad-xs)] phone:h-[52px]">
      <WindowHeadOr windowId={windowId ?? null} slot="title"><fieldset ref={chooser} disabled={busy} className="contents">
        <ScreenerMenu label={CHOOSER} items={chooserItems} grabsWindow={windowId != null}><span className="truncate text-[length:var(--ctrl-fs-b)] font-[500]">{chosen.title}</span><ChevronIcon /></ScreenerMenu>
      </fieldset>
      {summary}</WindowHeadOr>
      {saveShown && <button type="button" title="저장 (Ctrl+S)" className="btn btn-sm flex-none phone:h-11 phone:min-w-11" disabled={!canSave} onClick={save}>{busy ? "저장 중" : "저장"}</button>}
      <EditConditionsButton ref={opener} count={draft.conditions.length} expanded={editing} onClick={() => onEditingChange(!editing)} />
      {tools}
    </div>
    {rows?.(code)}
    {belowHead}
    {rename !== null && <Popover anchor={head} focusTarget={renameOpener} role="dialog" aria-label="조건식 이름 바꾸기" onClose={() => setRename(null)}>
      <PopoverFrame head={{ title: "조건식 이름 바꾸기" }}>
        <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); change((d) => ({ ...d, name: rename })); setRename(null); }}>
          <label className="text-s">조건식 이름<input autoFocus aria-label="조건식 이름" value={rename} onChange={(e) => setRename(e.target.value)} className="ui-field mt-1 w-full px-2" /></label>
          <button type="submit" className="btn-primary h-[var(--ctl-m)]">적용</button>
        </form>
      </PopoverFrame>
    </Popover>}
    {refusal && <div role="alert" className="flex items-start gap-2 px-3 pb-2 text-xs text-danger">
      <div className="min-w-0 flex-1">
        <p>백테스트로 열 수 없습니다</p>
        <ul>{refusal.reasons.map((reason, at) => <li key={at}>{reason}</li>)}</ul>
      </div>
      <button type="button" className="icon-btn flex-none" aria-label="백테스트 안내 닫기" onClick={backtest.dismiss}><CloseIcon /></button>
    </div>}
    {!pastMode && blocked && blockedHint && <p className="px-3 pb-2 text-xs text-warning">{BLOCKED_HINT}</p>}
    {!editing && nameError && <p role="alert" className="px-3 pb-2 text-xs text-danger">{nameError}</p>}
    {invalid && !alerts.includes(FIX_INVALID) && <p className="px-3 pb-2 text-xs text-warning">{FIX_INVALID}</p>}
    {!editing && alerts.map((message) => <p key={message} role="alert" className="px-3 pb-2 text-xs text-danger">{message}</p>)}
    {editing && <EditorWindow screenId={chosen.source.id} draft={draft} section={section} opener={opener} flagged={flagged} nameError={nameError} canSave={canSave} busy={busy} alerts={alerts} unsavedCopy={chosen.dirty && draft.conditions.some((line) => line.kind === "custom_indicator" && line.copiedFrom !== undefined)} pastMode={pastMode} code={code} dock={dock} onChange={change} onClose={() => onEditingChange(false)} onSave={save} onRun={onRun} />}
  </section>;
}

interface WindowProps {
  screenId: string;
  draft: ScreenDraft;
  section: RefObject<HTMLElement | null>;
  opener: RefObject<HTMLButtonElement | null>;
  flagged: boolean;
  nameError: string | null;
  canSave: boolean;
  busy: boolean;
  alerts: readonly string[];
  unsavedCopy: boolean;
  pastMode: boolean;
  code?: LineCode;
  dock?: HTMLElement | null;
  onChange(update: (draft: ScreenDraft) => ScreenDraft): void;
  onClose(): void;
  onSave(): void;
  onRun(): void;
}

function EditorWindow({ screenId, draft, section, opener, flagged, nameError, canSave, busy, alerts, unsavedCopy, pastMode, code, dock, onChange, onClose, onSave, onRun }: WindowProps) {
  const docked = dock !== undefined;
  const body = useRef<HTMLDivElement>(null);
  const [presetVersion, setPresetVersion] = useState(0);
  const pastBlocks = pastMode ? checkPastDraft(draft).blocks : [];
  useLayoutEffect(() => {
    if (document.activeElement?.closest(".code-sheet")) return;
    const invalid = flagged ? body.current?.parentElement?.querySelector<HTMLElement>('[aria-invalid="true"]') : null;
    (invalid ?? (docked ? null : body.current))?.focus();
  }, [flagged, docked]);
  const beside = () => {
    const panel = section.current?.closest("aside")?.getBoundingClientRect();
    const own = section.current?.getBoundingClientRect();
    return panel && own ? { left: panel.left, right: panel.right, top: own.top, bottom: own.bottom } : undefined;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || !(event.target instanceof Element) || event.target.closest("[popover], [data-screen-editor]") !== event.currentTarget) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key === "Enter") { event.preventDefault(); onRun(); }
    else if (command && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") { event.preventDefault(); onSave(); }
    else if (!command && !event.altKey && event.key.toLowerCase() === "n" && !isTypingTarget(event.target)) { event.preventDefault(); event.currentTarget.querySelector<HTMLButtonElement>("[data-add-condition]")?.click(); }
  };
  const content = (
    <PopoverFrame>
    <header className="flex flex-none items-center gap-2 py-2 pl-2 pr-2">
      <input aria-label="조건식 이름" aria-invalid={nameError !== null} disabled={busy} autoComplete="off" value={draft.name} onChange={(e) => onChange((d) => ({ ...d, name: e.target.value }))} className="min-w-0 flex-1 rounded-m border border-transparent bg-transparent px-2 py-1 text-b font-medium text-text outline-none hover:border-line focus:border-accent aria-invalid:border-danger" />
      <button type="button" className="icon-btn flex-none" aria-label="닫기" onClick={onClose}><CloseIcon /></button>
    </header>
    <div role="group" aria-label="빠른 조건 프리셋" className="sentence-part flex-none px-4 pb-1">
      <span className="sentence-part-name">예시</span>
      <div className="flex min-h-7 flex-wrap items-center gap-1">
      {SCREENER_QUICK_PRESETS.map((preset: ScreenerQuickPreset) => (
        <button
          key={preset.id}
          type="button"
          disabled={busy}
          className="h-[var(--ctl-s)] rounded-full bg-raised px-2 text-xs text-text-2 hover:bg-hover hover:text-text disabled:text-[var(--text-off)]"
          onClick={() => {
            setPresetVersion((version) => version + 1);
            onChange((current) => {
              const next = draftOf({ id: "", ...preset.screen });
              const keepName = current.name.trim() !== "" && current.name.trim() !== "새 조건식" && !SCREENER_QUICK_PRESETS.some((p) => p.screen.name === current.name.trim());
              return keepName ? { ...next, name: current.name } : next;
            });
          }}
        >
          {preset.label}
        </button>
      ))}
      </div>
    </div>
    <div ref={body} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto pt-3">
      <DeferredSentenceFields key={`${screenId}:${presetVersion}`} draft={draft} locked={busy} pastMode={pastMode} code={code} onChange={onChange} />
    </div>
    <footer className="flex flex-none items-center gap-2 px-4 pb-3 pt-1">
      <div className="min-w-0 flex-1 text-xs">
        {pastBlocks.length > 0 && <p role="alert" className="text-danger">과거 실행 불가 {pastBlocks.length}건</p>}
        {unsavedCopy && <p className="text-right text-text-3">바뀐 조건식을 아직 저장하지 않았습니다</p>}
        {[nameError, ...alerts].map((message) => message && <p key={message} role="alert" className="text-danger">{message}</p>)}
      </div>
      <button type="button" title="저장 (Ctrl+S)" aria-keyshortcuts="Control+S Meta+S" className="btn-primary btn-sm flex-none" disabled={!canSave} onClick={onSave}>{busy ? "저장 중" : "저장"}</button>
    </footer>
    </PopoverFrame>
  );
  if (dock === undefined) return <Popover role="dialog" aria-label="조건 편집 창" anchor={opener} anchorRect={beside} placement="left" focus={false} blockChartKeys={false} onClose={onClose} onKeyDown={onKeyDown} solid className="sentence-editor-window flex w-[476px] flex-col">{content}</Popover>;
  return dock && createPortal(<section aria-label="조건 편집 창" data-screen-editor="" className="sentence-editor-docked" onKeyDown={onKeyDown}>{content}</section>, dock);
}
