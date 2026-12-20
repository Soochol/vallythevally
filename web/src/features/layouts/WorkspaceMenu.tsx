import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { LAYOUT_PRESETS, presetById, type LayoutPresetId } from "../../layout/presets";
import { formatKstClock } from "../../lib/time";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useLadderDensity, useUiStore } from "../../stores/ui";
import { CheckIcon, ChevronIcon, CopyIcon, DockIcon, PenIcon, PlusIcon, TrashIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Kbd } from "../ui/Kbd";
import { rovingTarget } from "../ui/roving";
import { useLayoutsStore } from "./controller";
import { formatLayoutUpdatedAt, LayoutPreview } from "./LayoutPreview";
import { useHoveredLayoutPreview } from "./layoutPreviewCache";
import { acknowledgeLayoutMenuFocus, layoutMenu, type LayoutNaming, useLayoutMenuPresentation } from "./presentation";
import { matchesLayoutSaveKey } from "./useLayoutSaveKey";

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"]';

type PreviewTarget =
  | { readonly kind: "saved"; readonly id: string }
  | { readonly kind: "preset"; readonly id: LayoutPresetId };

export function WorkspaceMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const { surface, focus } = useLayoutMenuPresentation();
  const layout = useLayoutStore((s) => s.layout);
  const dirty = useLayoutStore((s) => s.dirty);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const placementMode = useUiStore((s) => s.prefs.placementMode);
  const density = useLadderDensity();
  const persistPhase = usePersistStore((s) => s.phase);
  const layoutSave = usePersistStore((s) => s.saves.layout);
  const { phase, layouts } = useLayoutsStore();

  const offline = persistPhase.kind !== "ready";
  const busy = phase === "busy";
  const saving = persistPhase.kind === "restoring" || layoutSave.kind === "saving";
  const saveFailed = layoutSave.kind === "failed" || persistPhase.kind === "offline";
  const menuOpen = surface.kind === "menu";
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
      target = node?.querySelector<HTMLElement>('.ws-list [role="menuitemradio"][aria-checked="true"]')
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

    if (matchesLayoutSaveKey(event.nativeEvent)) {
      event.preventDefault();
      void layoutMenu.save();
      return;
    }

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
  const currentSummary = layouts.find((entry) => entry.id === layout.id) ?? null;
  const savedAtMs = layoutSave.kind === "saved"
    ? layoutSave.at
    : currentSummary && currentSummary.updatedAt > 0
      ? currentSummary.updatedAt * 1000
      : null;
  const savedClock = savedAtMs !== null ? formatKstClock(Math.floor(savedAtMs / 1000)) : null;

  const dotState = saving ? "saving" : saveFailed ? "failed" : dirty ? "dirty" : "saved";
  const statusText = saving
    ? "저장 중…"
    : saveFailed
      ? "저장 실패"
      : dirty
        ? "변경됨"
        : savedClock
          ? `저장됨 · ${savedClock}`
          : "저장됨";

  return (
    <div className="ws-pill">
      <button
        ref={trigger}
        data-layout-trigger=""
        data-layout-dirty={dirty ? "true" : undefined}
        data-layout-save-failed={saveFailed ? "true" : undefined}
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
        {saveFailed ? (
          <span className="ws-dirty-chip" data-state="failed">
            <span className="ws-dot" data-state="failed" aria-hidden="true" />
            저장 실패
          </span>
        ) : dirty ? (
          <span className="ws-dirty-chip" data-state="dirty">
            <span className="ws-dot" data-state="dirty" aria-hidden="true" />
            변경됨
          </span>
        ) : saving ? (
          <span className="ws-dot" data-state="saving" aria-hidden="true" title="저장 중…" />
        ) : null}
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
          <PopoverFrame
            head={{
              title: "레이아웃",
              aside: (
                <span className="ws-meta">
                  <span className="ws-dot" data-state={dotState} aria-hidden="true" />
                  <span>{statusText}</span>
                </span>
              ),
            }}
          >
          <div className="ws-cur">
            {naming ? (
              <InlineNameForm naming={naming} busy={busy} inputRef={nameInput} />
            ) : (
              <>
                <div className="ws-cur-top">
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
                      aria-label="다른 이름으로 저장"
                      disabled={busy}
                      onClick={() => layoutMenu.startNaming("saveAs")}
                    >
                      <CopyIcon size={13} />
                      <span>다른 이름으로 저장</span>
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
                </div>
                <div className="ws-savebar">
                  <div className="ws-savebar-msg">
                    <span className={saveFailed ? "ws-savebar-title ws-savebar-title-failed" : "ws-savebar-title"}>
                      {saving
                        ? "저장 중…"
                        : saveFailed
                          ? "저장하지 못했습니다"
                          : dirty
                            ? "저장하지 않은 변경이 있습니다"
                            : "마지막 저장 판과 같습니다"}
                    </span>
                    {saveFailed ? (
                      <span className="ws-savebar-sub">
                        {layoutSave.kind === "failed" && layoutSave.reason === "too_large"
                          ? "설정이 64KB를 넘습니다. 지표나 비교 종목을 줄이세요"
                          : "초안은 이 브라우저에 남아 있습니다"}
                      </span>
                    ) : null}
                  </div>
                  <div className="ws-savebar-acts">
                    <button
                      type="button"
                      role="menuitem"
                      className="ws-act"
                      aria-label="되돌리기"
                      disabled={!dirty || saving || busy}
                      onClick={() => { layoutMenu.revert(); }}
                    >
                      되돌리기
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="ws-act ws-act-primary"
                      aria-label={saveFailed ? "다시 저장" : "저장"}
                      aria-keyshortcuts="Control+S Meta+S"
                      disabled={(!dirty && !saveFailed) || saving || busy}
                      onClick={() => { void layoutMenu.save(); }}
                    >
                      <span>{saveFailed ? "다시 저장" : "저장"}</span>
                      <Kbd className="ws-save-kbd" aria-hidden="true">Ctrl S</Kbd>
                    </button>
                  </div>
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
                    <span className="grid w-4 flex-none place-items-center" aria-hidden="true"><PlusIcon size={14} /></span>
                    <span className="ws-new-label">새 레이아웃</span>
                    <span className="ws-new-sub">{preset.name} 틀 · 창 {preset.windows.length}</span>
                  </button>
                ))}
              </div>
            </div>
            {hoveredPreset ? (
              <LayoutPreview
                name={hoveredPreset.name}
                windows={hoveredPreset.windows}
                placement={hoveredPreset.placement}
                mode={placementMode}
                canvasArea={canvasArea}
                density={density}
              />
            ) : previewSummary && previewSummary.id !== layout.id ? (
              <LayoutPreview
                name={previewSummary.name}
                windows={remotePreview.status === "ready" ? remotePreview.entry.windows : undefined}
                placement={remotePreview.status === "ready" ? remotePreview.entry.placement : undefined}
                loadState={remotePreview.status === "error" ? "error" : "loading"}
                mode={placementMode}
                canvasArea={canvasArea}
                density={density}
              />
            ) : (
              <LayoutPreview
                name={layout.name}
                windows={layout.windows}
                placement={layout.placement}
                mode={placementMode}
                canvasArea={canvasArea}
                density={density}
              />
            )}
          </div>
          </PopoverFrame>
        </Popover>
      )}
    </div>
  );
}

function InlineNameForm({ naming, busy, inputRef }: { naming: LayoutNaming; busy: boolean; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const id = useId();
  const title = naming.operation === "saveAs" ? "다른 이름으로 저장" : "이름 바꾸기";
  const rule = naming.operation === "saveAs"
    ? "지금 화면을 새 레이아웃으로 저장합니다 · 1~20자 · Enter 저장 · Esc 취소"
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
