import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { LAYOUT_PRESETS, presetById, type LayoutPresetId } from "../../layout/presets";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useLadderDensity, useUiStore } from "../../stores/ui";
import { CheckIcon, ChevronIcon, CopyIcon, DockIcon, Icon, PenIcon, PlusIcon, TidyIcon, TrashIcon, UndoIcon } from "../icons";
import { Popover } from "../overlay/Popover";
import { belowTopbar } from "../overlay/position";
import { Kbd } from "../ui/Kbd";
import { rovingTarget } from "../ui/roving";
import { layoutCommands, useLayoutsStore } from "./controller";
import { formatLayoutUpdatedAt, LayoutPreview } from "./LayoutPreview";
import { useHoveredLayoutPreview } from "./layoutPreviewCache";
import { acknowledgeLayoutMenuFocus, layoutMenu, type LayoutNaming, useLayoutMenuPresentation } from "./presentation";
import { useOverlapCount } from "./useOverlapCount";

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"]';
const UNDO_DISABLED_REASON = "되돌릴 배치 변경이 없습니다";
const REDO_DISABLED_REASON = "되돌린 배치가 없습니다";

type PreviewTarget =
  | { readonly kind: "saved"; readonly id: string }
  | { readonly kind: "preset"; readonly id: LayoutPresetId };

const RedoIcon = ({ size = 14 }: { size?: number }) => (
  <Icon size={size} path="M15 8H9a4.5 4.5 0 0 0 0 9h7M15 4l4 4-4 4" />
);

export function WorkspaceMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const { surface, focus } = useLayoutMenuPresentation();
  const layout = useLayoutStore((s) => s.layout);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const canUndo = useLayoutStore((s) => s.steps.length > 0);
  const canRedo = useLayoutStore((s) => s.redos.length > 0);
  const overlaps = useOverlapCount();
  const layoutMode = useUiStore((s) => s.prefs.layoutMode);
  const density = useLadderDensity();
  const persistPhase = usePersistStore((s) => s.phase);
  const layoutSave = usePersistStore((s) => s.saves.layout);
  const { phase, layouts } = useLayoutsStore();
  const reasonIds = useId();
  const undoReasonId = `${reasonIds}-undo-reason`;
  const redoReasonId = `${reasonIds}-redo-reason`;

  const offline = persistPhase.kind !== "ready";
  const busy = phase === "busy";
  const saving = busy || persistPhase.kind === "restoring" || layoutSave.kind === "pending" || layoutSave.kind === "saving";
  const saveFailed = layoutSave.kind === "failed" || persistPhase.kind === "offline";
  const menuOpen = surface.kind === "menu" && (!busy || surface.naming !== null);
  const naming = surface.kind === "menu" ? surface.naming : null;
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);

  useEffect(() => {
    if (!menuOpen) setPreviewTarget(null);
  }, [menuOpen]);

  const hoveredPreset = menuOpen && previewTarget?.kind === "preset" ? presetById(previewTarget.id) : null;
  const effectivePreviewId = menuOpen && previewTarget?.kind === "saved" ? previewTarget.id : layout.id;
  const previewSummary = hoveredPreset ? null : (layouts.find((entry) => entry.id === effectivePreviewId) ?? null);
  const remotePreview = useHoveredLayoutPreview({ active: menuOpen && hoveredPreset === null, target: previewSummary, currentId: layout.id });

  useLayoutEffect(() => {
    if (!focus || busy || offline) return;
    let target: HTMLElement | null = null;
    if (focus.target === "trigger") {
      target = trigger.current;
    } else if (focus.target === "name") {
      target = nameInput.current;
    } else {
      const node = panel.current;
      target = node?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')
        ?? node?.querySelector<HTMLElement>(`${MENU_ITEM_SELECTOR}:not(:disabled)`)
        ?? node
        ?? null;
    }
    if (!target?.isConnected) return;
    if (target instanceof HTMLButtonElement || target instanceof HTMLInputElement) {
      if (target.disabled) return;
    }
    target.focus({ preventScroll: true });
    if (target !== trigger.current) target.scrollIntoView?.({ block: "nearest" });
    if (document.activeElement === target) acknowledgeLayoutMenuFocus(focus.revision);
  }, [focus, busy, offline]);

  const keepFocusInPanel = (clicked: HTMLButtonElement) => {
    queueMicrotask(() => {
      const node = panel.current;
      if (!node?.isConnected) return;
      if (!clicked.disabled && document.activeElement === clicked) return;
      const fallback = node.querySelector<HTMLElement>('[role="group"][aria-label="배치"] [role="menuitem"]:not(:disabled)')
        ?? node.querySelector<HTMLElement>(`${MENU_ITEM_SELECTOR}:not(:disabled)`)
        ?? node;
      fallback.focus({ preventScroll: true });
    });
  };

  const handlePopoverClose = (reason: "escape" | "outside") => {
    const current = useLayoutMenuPresentation.getState().surface;
    if (useLayoutsStore.getState().phase !== "ready") return;
    if (reason === "escape" && current.kind === "menu" && current.naming !== null) {
      layoutMenu.cancelNaming();
      return;
    }
    layoutMenu.dismissMenu();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (naming !== null) return;

    if (event.key === "Tab") {
      layoutMenu.dismissMenu();
      return;
    }

    const node = panel.current;
    if (!node) return;
    const items = [...node.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR)];
    const currentIndex = items.findIndex((item) => item === document.activeElement);

    if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      const next = rovingTarget(items.map((item) => item.disabled), currentIndex, event.key);
      if (next !== null) {
        event.preventDefault();
        const target = items[next];
        target?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ block: "nearest" });
      }
      return;
    }

    if (!event.ctrlKey && !event.metaKey && !event.altKey && /^[1-9]$/.test(event.key)) {
      const entry = layouts[Number(event.key) - 1];
      if (entry) {
        event.preventDefault();
        void layoutMenu.select(entry.id);
      }
    }
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const currentSummary = layouts.find((entry) => entry.id === layout.id);
  const currentUpdatedLabel = currentSummary ? formatLayoutUpdatedAt(currentSummary.updatedAt, nowSec) : "";
  const dotState = saving || saveFailed ? "saving" : "saved";
  const statusText = saving ? "저장 중" : saveFailed ? "저장 실패" : "자동 저장됨";

  return (
    <div className="ws-pill">
      <button
        ref={trigger}
        data-layout-trigger=""
        type="button"
        className="ws-pill-main"
        aria-label={`레이아웃: ${layout.name}`}
        title={`레이아웃: ${layout.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={offline || busy}
        onClick={() => { void layoutMenu.toggle(); }}
      >
        <DockIcon size={15} />
        <span className="ws-pill-name">{layout.name}</span>
        <span className="ws-dot" data-state={dotState} aria-hidden="true" title={statusText} />
        <ChevronIcon size={12} />
      </button>
      {menuOpen && (
        <Popover
          panelRef={panel}
          anchor={trigger}
          focusTarget={trigger}
          minTop={belowTopbar}
          onClose={handlePopoverClose}
          role="menu"
          aria-label="레이아웃"
          className="ws-pop"
          onKeyDown={handleKeyDown}
        >
          <div className="ws-head">
            <span className="ws-title">레이아웃</span>
            <span className="ws-meta">
              <span className="ws-dot" data-state={dotState} aria-hidden="true" />
              <span>{statusText}</span>
            </span>
          </div>
          <div className="ws-cur">
            {naming ? (
              <InlineNameForm naming={naming} busy={busy} inputRef={nameInput} />
            ) : (
              <>
                <div className="ws-cur-info">
                  <span className="ws-cur-label">지금 레이아웃</span>
                  <strong className="ws-cur-name">{layout.name}</strong>
                </div>
                <div className="ws-cur-acts">
                  <button
                    type="button"
                    role="menuitem"
                    className="ws-act"
                    aria-label="이름 바꾸기"
                    title={`이름 바꾸기: ${layout.name}`}
                    disabled={busy}
                    onClick={() => layoutMenu.startNaming("rename")}
                  >
                    <PenIcon size={13} />
                    <span>이름 바꾸기</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ws-act"
                    aria-label="새 이름으로 저장"
                    title="지금 배치를 새 이름으로 저장"
                    disabled={busy}
                    onClick={() => layoutMenu.startNaming("saveAs")}
                  >
                    <CopyIcon size={13} />
                    <span>복제</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ws-act ws-act-danger"
                    aria-label="지우기"
                    title={layouts.length <= 1 ? "레이아웃은 하나 이상 있어야 합니다" : "이 레이아웃 지우기"}
                    disabled={layouts.length <= 1 || busy}
                    onClick={() => { void layoutMenu.confirmDelete(); }}
                  >
                    <TrashIcon size={13} />
                    <span>지우기</span>
                  </button>
                </div>
              </>
            )}
          </div>
          <div className="ws-body">
            <div className="ws-col">
              <div className="ws-group-label" aria-hidden="true">다른 레이아웃으로 바꾸기</div>
              <div className="ws-list" role="group" aria-label="레이아웃 목록">
                {layouts.map((entry, index) => {
                  const isCurrent = entry.id === layout.id;
                  const hint = isCurrent ? "지금" : formatLayoutUpdatedAt(entry.updatedAt, nowSec);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isCurrent}
                      aria-label={entry.name}
                      className="ws-row"
                      disabled={busy}
                      onMouseEnter={() => setPreviewTarget({ kind: "saved", id: entry.id })}
                      onFocus={() => setPreviewTarget({ kind: "saved", id: entry.id })}
                      onClick={() => { void layoutMenu.select(entry.id); }}
                    >
                      {index < 9 ? (
                        <Kbd variant="box" className="ws-idx" aria-hidden="true">{index + 1}</Kbd>
                      ) : (
                        <span className="ws-idx ws-idx-empty" aria-hidden="true" />
                      )}
                      <span className="ws-row-main">
                        <span className="ws-row-name">{entry.name}</span>
                        {isCurrent && (
                          <span className="ws-row-chk" aria-hidden="true">
                            <CheckIcon size={13} />
                          </span>
                        )}
                      </span>
                      {hint && <span className="ws-row-hint" aria-hidden="true">{hint}</span>}
                    </button>
                  );
                })}
              </div>
              <div
                role="group"
                aria-label="새 레이아웃 만들기"
                data-layout-presets=""
                className="ws-new-group"
              >
                {LAYOUT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitem"
                    data-preset-id={preset.id}
                    className="ws-row ws-new-row"
                    disabled={busy}
                    onMouseEnter={() => setPreviewTarget({ kind: "preset", id: preset.id })}
                    onFocus={() => setPreviewTarget({ kind: "preset", id: preset.id })}
                    onClick={() => { void layoutMenu.createFromPreset(preset.id); }}
                  >
                    <PlusIcon size={14} />
                    <span className="ws-new-label">새 레이아웃</span>
                    <span className="ws-new-sub">{preset.name} 틀 · 창 {preset.windows.length}</span>
                  </button>
                ))}
              </div>
            </div>
            {hoveredPreset ? (
              <LayoutPreview
                name={hoveredPreset.name}
                updatedLabel="틀"
                windows={hoveredPreset.windows}
                placement={hoveredPreset.placement}
                mode={layoutMode}
                canvasArea={canvasArea}
                density={density}
              />
            ) : previewSummary && previewSummary.id !== layout.id ? (
              <LayoutPreview
                name={previewSummary.name}
                updatedLabel={formatLayoutUpdatedAt(previewSummary.updatedAt, nowSec)}
                windows={remotePreview.status === "ready" ? remotePreview.entry.windows : undefined}
                placement={remotePreview.status === "ready" ? remotePreview.entry.placement : undefined}
                loadState={remotePreview.status === "error" ? "error" : "loading"}
                mode={layoutMode}
                canvasArea={canvasArea}
                density={density}
              />
            ) : (
              <LayoutPreview
                name={layout.name}
                updatedLabel={currentUpdatedLabel}
                windows={layout.windows}
                placement={layout.placement}
                mode={layoutMode}
                canvasArea={canvasArea}
                density={density}
              />
            )}
          </div>
          <div className="ws-foot" role="group" aria-label="배치">
            <span className="ws-foot-title">창 배치</span>
            <button
              type="button"
              role="menuitem"
              className="ws-act"
              disabled={busy}
              onClick={() => {
                layoutCommands.resetPlacement();
                layoutMenu.dismissMenu();
              }}
            >
              <TidyIcon size={13} />
              <span>가지런히 놓기</span>
              {overlaps > 0 && <span className="ws-act-hint">겹침 {overlaps}</span>}
            </button>
            <button
              type="button"
              role="menuitem"
              className="ws-act"
              aria-label="배치 되돌리기"
              aria-describedby={!canUndo ? undoReasonId : undefined}
              title={canUndo ? "배치 되돌리기 (Ctrl+Z)" : UNDO_DISABLED_REASON}
              disabled={!canUndo || busy}
              onClick={(event) => {
                useLayoutStore.getState().undoArrangement();
                keepFocusInPanel(event.currentTarget);
              }}
            >
              <UndoIcon size={13} />
              <span>되돌리기</span>
            </button>
            {!canUndo && <span id={undoReasonId} className="sr-only">{UNDO_DISABLED_REASON}</span>}
            <button
              type="button"
              role="menuitem"
              className="ws-act"
              aria-label="배치 다시 하기"
              aria-describedby={!canRedo ? redoReasonId : undefined}
              title={canRedo ? "배치 다시 하기 (Ctrl+Shift+Z)" : REDO_DISABLED_REASON}
              disabled={!canRedo || busy}
              onClick={(event) => {
                useLayoutStore.getState().redoArrangement();
                keepFocusInPanel(event.currentTarget);
              }}
            >
              <RedoIcon size={13} />
              <span>다시 하기</span>
            </button>
            {!canRedo && <span id={redoReasonId} className="sr-only">{REDO_DISABLED_REASON}</span>}
            {layouts.length > 1 && <span className="ws-foot-hint">숫자 키로 바로 열기</span>}
          </div>
        </Popover>
      )}
    </div>
  );
}

function InlineNameForm({ naming, busy, inputRef }: { naming: LayoutNaming; busy: boolean; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const id = useId();
  const title = naming.operation === "saveAs" ? "복제 — 새 이름으로 저장" : "이름 바꾸기";
  const rule = naming.operation === "saveAs"
    ? "지금 배치를 복제합니다 · 1~20자 · Enter 저장 · Esc 취소"
    : "1~20자 · Enter 저장 · Esc 취소";
  const describedBy = naming.error ? `${id}-error ${id}-rule` : `${id}-rule`;

  return (
    <form
      className="ws-namer"
      onSubmit={(event) => {
        event.preventDefault();
        void layoutMenu.submitName();
      }}
    >
      <div className="ws-namer-label">{title}</div>
      <div className="ws-namer-row">
        <input
          ref={inputRef}
          type="text"
          className="ws-name-input"
          aria-label="레이아웃 이름"
          value={naming.value}
          disabled={busy}
          autoFocus
          aria-invalid={naming.error !== null}
          aria-describedby={describedBy}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => layoutMenu.changeName(event.target.value)}
        />
        <button type="submit" className="ws-act ws-act-primary" disabled={busy}>저장</button>
      </div>
      {naming.error && <div id={`${id}-error`} role="alert" className="ws-namer-err">{naming.error}</div>}
      <div id={`${id}-rule`} className="ws-namer-rule">{rule}</div>
    </form>
  );
}
