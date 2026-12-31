import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { MEMO_EFFECTS, memoColorLabel, memoDotColor, QUICK_MEMO_COLORS } from "../../lib/memoStyle";
import { MAX_WATCH_MEMO, memoText } from "../../lib/watchlist";
import { useThemeMode } from "../../persist/useThemeMode";
import { Popover, useLayerEscape } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { MemoPalette, MemoShapes } from "./MemoColorControls";
import { MemoIconPicker, useMemoIconPickerState } from "./MemoIconPicker";
import { MemoIcon } from "./memoIcons";
import { useMemoDraft } from "./useMemoDraft";
import { editMemo } from "./watchlistEdits";

export type MemoEditorEnd = "done" | "outside";

export function MemoNameInput({ listId, group, onDone }: { readonly listId: string; readonly group: WatchGroup; readonly onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const { commit } = useMemoDraft(listId, group);
  const [typed, setTyped] = useState(group.name);
  const [shownName, setShownName] = useState(group.name);
  if (group.name !== shownName) {
    setShownName(group.name);
    if (memoText(typed) !== group.name) setTyped(group.name);
  }
  useEffect(() => input.current?.focus({ preventScroll: false }), []);
  return (
    <input
      ref={input}
      type="text"
      className="watch-memo-field"
      aria-label="메모 글자"
      placeholder="메모"
      maxLength={MAX_WATCH_MEMO}
      autoComplete="off"
      spellCheck={false}
      value={typed}
      onChange={(event) => {
        setTyped(event.target.value);
        commit({ name: event.target.value });
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onDone();
      }}
    />
  );
}

type BarPanel = "icon" | "color" | "shape";

interface MemoEditBarProps {
  readonly listId: string;
  readonly group: WatchGroup;
  readonly root: RefObject<HTMLElement | null>;
  readonly onClose: (end: MemoEditorEnd) => void;
}

const keepsTyping = (event: React.MouseEvent) => {
  if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
};

function PanelEscape({ onClose }: { readonly onClose: () => void }) {
  useLayerEscape(true, onClose);
  return null;
}

export function MemoEditBar({ listId, group, root, onClose }: MemoEditBarProps) {
  const mode = useThemeMode();
  const [before] = useState(group);
  const [panel, setPanel] = useState<BarPanel | null>(null);
  const picker = useMemoIconPickerState();
  const draft = useMemoDraft(listId, group);
  const { currentColor, currentIcon, currentOpacity, currentEffect, currentIconTint } = draft;
  const [row] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return root.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(group.id)}"] [data-memo-row]`) ?? null;
    },
  }));
  const toggle = (next: BarPanel) => setPanel((now) => (now === next ? null : next));
  const pageIcons = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (panel !== "icon" || event.target instanceof HTMLInputElement) return;
    if ((event.key === "ArrowRight" && picker.stepPage(1)) || (event.key === "ArrowLeft" && picker.stepPage(-1))) event.preventDefault();
  };
  const close = (reason: "escape" | "outside") => {
    if (reason === "outside") return onClose("outside");
    const { name, icon, color, opacity, effect, iconTint } = before;
    editMemo(listId, group.id, { name, icon, color, opacity, effect, iconTint });
    onClose("done");
  };
  return (
    <Popover
      anchor={row}
      follow
      focus={false}
      restoreFocus={false}
      isInside={(target) => row.current?.contains(target) === true}
      role="dialog"
      aria-label="메모 고치기"
      className="watch-memo-bar"
      onMouseDown={keepsTyping}
      onKeyDown={pageIcons}
      onClose={close}
    >
      <PopoverFrame>
      <div className="watch-memo-tools">
        <button type="button" className="watch-memo-tool" aria-label="아이콘" title="아이콘" aria-expanded={panel === "icon"} onClick={() => toggle("icon")}>
          {currentIcon === undefined ? "아이콘" : <MemoIcon icon={currentIcon} color={undefined} />}
        </button>
        <span className="watch-memo-tool-gap" />
        <button type="button" className="watch-memo-quick" data-none="" aria-label="색 없음" title="색 없음" aria-pressed={currentColor === undefined} onClick={() => draft.pickColor(undefined)}><i /></button>
        {QUICK_MEMO_COLORS.map((hex) => (
          <button key={hex} type="button" className="watch-memo-quick" data-memo-quick={hex} aria-label={memoColorLabel(hex) ?? hex} title={memoColorLabel(hex) ?? hex} aria-pressed={currentColor === hex} onClick={() => draft.pickColor(hex)}>
            <i style={{ background: memoDotColor(hex, mode) }} />
          </button>
        ))}
        <button type="button" className="watch-memo-tool" aria-expanded={panel === "color"} onClick={() => toggle("color")}>더 보기</button>
        <span className="watch-memo-tool-gap" />
        <button type="button" className="watch-memo-tool" aria-label={`모양 ${MEMO_EFFECTS.find(({ id }) => id === currentEffect)!.label}`} title="모양" aria-expanded={panel === "shape"} onClick={() => toggle("shape")}>
          {MEMO_EFFECTS.find(({ id }) => id === currentEffect)!.label}
        </button>
      </div>
      {panel !== null && (
        <div className="watch-memo-panel" data-panel={panel}>
          <PanelEscape onClose={() => setPanel(null)} />
          {panel === "icon" && (
            <MemoIconPicker
              state={picker}
              icon={currentIcon}
              iconTint={currentIconTint}
              hasColor={currentColor !== undefined}
              onPickIcon={draft.pickIcon}
              onToggleIconTint={(checked) => draft.commit({ iconTint: checked })}
            />
          )}
          {panel === "color" && <MemoPalette color={currentColor} opacity={currentOpacity} opacityUsed={currentEffect !== "quiet"} onPickColor={draft.pickColor} onChangeOpacity={draft.changeOpacity} />}
          {panel === "shape" && <MemoShapes color={currentColor} opacity={currentOpacity} effect={currentEffect} mode={mode} onPickEffect={draft.pickEffect} />}
        </div>
      )}
      </PopoverFrame>
    </Popover>
  );
}
