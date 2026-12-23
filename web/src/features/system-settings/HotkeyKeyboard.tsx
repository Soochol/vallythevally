import { type KeyboardEvent, useRef, useState } from "react";
import { type ActionKeys, keyLabel } from "../../lib/hotkeys";
import { HotkeyKeyPieces } from "./HotkeyKeyPieces";
import {
  activeModifiers,
  capAfterMove,
  capIdOf,
  type CapMove,
  capName,
  capStateOf,
  comboKeyString,
  FIRST_CAP_ID,
  KEYBOARD_COLUMNS,
  KEYBOARD_ROWS,
  keymapOf,
  NO_MODIFIERS,
  toggleModifier,
  unionModifiers,
} from "./hotkeyKeymap";
import { keyPieces, lockedReason } from "./hotkeysView";
import { useHeldModifiers } from "./useHeldModifiers";

const MOVES: ReadonlySet<string> = new Set<CapMove>(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

interface Props {
  readonly keys: ActionKeys;
  readonly recording: boolean;
  onRebind(actionId: string, key: string): void;
}

export function HotkeyKeyboard({ keys, recording, onRebind }: Props) {
  const held = useHeldModifiers(recording);
  const [toggled, setToggled] = useState(NO_MODIFIERS);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [focusId, setFocusId] = useState(FIRST_CAP_ID);
  const caps = useRef(new Map<string, HTMLButtonElement>());
  const mods = unionModifiers(held, toggled);
  const view = keymapOf(keys, mods);
  const modNames = activeModifiers(mods);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!MOVES.has(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    caps.current.get(capAfterMove(focusId, e.key as CapMove))?.focus();
  };

  const setCap = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) caps.current.set(id, el);
    else caps.current.delete(id);
  };

  const info = () => {
    if (selectedCode !== null) {
      const combo = comboKeyString(selectedCode, mods);
      const state = capStateOf(view, selectedCode, mods);
      return (
        <>
          <div className="hk-combo"><HotkeyKeyPieces pieces={keyPieces(combo)} /></div>
          <b>{state.kind === "bound" ? state.action.name : state.kind === "locked" ? "바꿀 수 없는 키" : "빈 키"}</b>
          <p>{state.kind === "bound" ? "아래 목록에서 키를 바꿀 수 있습니다" : state.kind === "locked" ? lockedReason(combo) : "아래 목록에서 동작에 이 키를 더할 수 있습니다"}</p>
          {state.kind === "bound" && (
            <button type="button" className="btn btn-sm hk-rebind" onClick={() => onRebind(state.action.id, combo)}>키 바꾸기</button>
          )}
        </>
      );
    }
    return (
      <>
        <div className="hk-num">{view.boundCount}</div>
        <b>{modNames.length > 0 ? `${modNames.join(" ")} 조합` : "한 번에 누르는 키"}</b>
        <p>{modNames.length > 0 ? "다시 누르면 조합을 풉니다" : "Shift, Alt, Ctrl을 누르면 조합이 보입니다"}</p>
      </>
    );
  };

  return (
    <div className="hk-map">
      <div role="group" aria-label="키보드 그림" className="hk-kbd" onKeyDown={onKeyDown}>
        {KEYBOARD_ROWS.map((cells, row) => (
          <div key={row} className="hk-kr" style={{ gridTemplateColumns: `repeat(${KEYBOARD_COLUMNS}, var(--hk-half))` }}>
            {cells.map((cell, index) => {
              const span = { gridColumn: `span ${cell.span}` };
              if (cell.type === "gap") return <span key={index} aria-hidden="true" style={span} />;
              const id = capIdOf(cell);
              if (cell.type === "modifier") {
                const active = mods[cell.modifier];
                return (
                  <button key={id} ref={setCap(id)} type="button" style={span} className="hk-cap" data-kind="modifier" data-held={held[cell.modifier] || undefined} aria-pressed={active} aria-label={`${cell.modifier} 조합 보기`} tabIndex={focusId === id ? 0 : -1} onFocus={() => setFocusId(id)} onClick={() => setToggled(toggleModifier(toggled, cell.modifier))}>
                    {cell.modifier}
                  </button>
                );
              }
              const state = capStateOf(view, cell.code, mods);
              return (
                <button key={id} ref={setCap(id)} type="button" style={span} className="hk-cap" data-kind={state.kind} aria-pressed={selectedCode === cell.code} aria-label={capName(view, cell.code, mods)} title={state.kind === "bound" ? `${keyLabel(comboKeyString(cell.code, mods))} ${state.action.name}` : undefined} tabIndex={focusId === id ? 0 : -1} onFocus={() => setFocusId(id)} onClick={() => setSelectedCode(selectedCode === cell.code ? null : cell.code)}>
                  {cell.label}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="hk-info" role="status" aria-live="polite">
        {info()}
        {view.offPicture.length > 0 && <p className="hk-off">그림에 없는 키 {view.offPicture.length}개는 아래 목록에서 봅니다</p>}
      </div>
    </div>
  );
}
