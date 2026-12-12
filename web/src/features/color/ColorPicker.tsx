import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { FALLBACK_PICKED_COLOR, hexToHsv, hsvToHex, isHexColor, normalizeHex, type HexColor, type HsvColor } from "../../lib/colors";
import { CheckIcon, ChevronIcon, CloseIcon } from "../../ui/icons";
import { Switch } from "../ui/Switch";
import { ColorGrid } from "./ColorGrid";

const RECENT_KEY = "vv.recent-colors.v1";
const SELF_ENTER_CONTROL = "button, a[href], [role='button'], [role='tab'], [role='switch'], [role='link']";
const EMPTY_RECENT: readonly HexColor[] = [];
const recentListeners = new Set<() => void>();
let cachedRecentRaw: string | null | undefined;
let cachedRecentList: readonly HexColor[] = EMPTY_RECENT;

export function rememberColor(color: HexColor): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([color, ...readRecent().filter((c) => c !== color)].slice(0, 8))); } catch {}
  cachedRecentRaw = undefined;
  for (const listener of recentListeners) listener();
}

export function readRecent(): HexColor[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(stored) ? [...new Set(stored.filter(isHexColor))].slice(0, 8) : [];
  } catch {
    return [];
  }
}

function recentSnapshot(): readonly HexColor[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(RECENT_KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRecentRaw) return cachedRecentList;
  cachedRecentRaw = raw;
  cachedRecentList = readRecent();
  return cachedRecentList;
}

function subscribeRecentColors(listener: () => void): () => void {
  recentListeners.add(listener);
  return () => { recentListeners.delete(listener); };
}

export function useRecentColors(): readonly HexColor[] {
  return useSyncExternalStore(subscribeRecentColors, recentSnapshot, () => EMPTY_RECENT);
}

export function resolvedColor(value: string): HexColor {
  const direct = normalizeHex(value);
  if (direct) return direct;
  const variable = typeof document === "undefined" ? undefined : /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  return (variable ? normalizeHex(getComputedStyle(document.documentElement).getPropertyValue(variable)) : null) ?? FALLBACK_PICKED_COLOR;
}

export interface ColorOpacityControl {
  value: number;
  min?: number;
  max?: number;
  onChange(opacity: number): void;
}

export interface ColorToggleControl {
  label: string;
  checked: boolean;
  onChange(checked: boolean): void;
}

export function ColorPicker({ label, value, width = 1, compact = false, opacity, toggle, onOpen, onChange, onConfirm, onRevert }: {
  label: string;
  value: string;
  width?: number;
  compact?: boolean;
  opacity?: ColorOpacityControl;
  toggle?: ColorToggleControl;
  onOpen?(): void;
  onChange(color: HexColor): void;
  onConfirm?(): void;
  onRevert?(): void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<(() => void) | null>(null);
  const swatchOpacity = toggle && !toggle.checked ? 0 : opacity ? opacity.value : 1;
  return (
    <div className="color-control" data-compact={compact}>
      <button
        ref={trigger}
        type="button"
        className="color-trigger"
        aria-label={`${label} 선택`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            confirmRef.current?.();
            return;
          }
          onOpen?.();
          setOpen(true);
        }}
      >
        <i className={opacity || toggle ? "color-swatch-alpha" : undefined} style={opacity || toggle ? undefined : { background: value }}>
          {(opacity || toggle) && <span style={{ background: value, opacity: swatchOpacity }} />}
        </i>
        <span>{isHexColor(value) ? value.toUpperCase() : "색상 선택"}</span>
        <ChevronIcon />
      </button>
      <span className="color-line-sample" role="img" aria-label={`${label} · 굵기 ${width} 선 샘플`}><i style={{ background: value, height: width, opacity: swatchOpacity }} /></span>
      {open && (
        <ColorDialog
          label={label}
          initial={resolvedColor(value)}
          width={width}
          opacity={opacity}
          toggle={toggle}
          trigger={trigger}
          confirmRef={confirmRef}
          onChange={onChange}
          onConfirm={onConfirm}
          onRevert={onRevert}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export function ColorDialog({ label, initial, width, trigger, confirmRef, startCustom = false, opacity, toggle, onChange, onConfirm, onRevert, onClose }: {
  label: string;
  initial: HexColor;
  width: number;
  startCustom?: boolean;
  opacity?: ColorOpacityControl;
  toggle?: ColorToggleControl;
  trigger: React.RefObject<HTMLButtonElement | null>;
  confirmRef?: React.RefObject<(() => void) | null>;
  onChange(color: HexColor): void;
  onConfirm?(): void;
  onRevert?(): void;
  onClose(): void;
}) {
  const id = useId();
  const snapshot = useRef({ color: initial, opacity: opacity?.value, checked: toggle?.checked });
  const dirtyColor = useRef(false);
  const dirtyAny = useRef(false);
  const closed = useRef(false);
  const [custom, setCustom] = useState(startCustom);
  const [hsv, setHsv] = useState(() => hexToHsv(initial));
  const [text, setText] = useState<string>(initial);
  const recent = useRecentColors();
  const color = hsvToHex(hsv);
  const valid = normalizeHex(text) !== null;

  const emitColor = (next: HexColor) => {
    dirtyColor.current = true;
    dirtyAny.current = true;
    onChange(next);
  };

  const choose = (next: HexColor) => {
    setHsv(hexToHsv(next));
    setText(next);
    emitColor(next);
  };

  const changeHsv = (next: HsvColor) => {
    const nextHex = hsvToHex(next);
    setHsv(next);
    setText(nextHex);
    emitColor(nextHex);
  };

  const confirm = () => {
    if (closed.current) return;
    closed.current = true;
    if (dirtyColor.current) rememberColor(color);
    onConfirm?.();
    onClose();
  };

  const revert = () => {
    if (closed.current) return;
    closed.current = true;
    if (onRevert) {
      if (dirtyAny.current) onRevert();
    } else {
      const start = snapshot.current;
      if (dirtyColor.current || color !== start.color) onChange(start.color);
      if (opacity && start.opacity !== undefined && opacity.value !== start.opacity) opacity.onChange(start.opacity);
      if (toggle && start.checked !== undefined && toggle.checked !== start.checked) toggle.onChange(start.checked);
    }
    onClose();
  };

  useLayoutEffect(() => {
    if (!confirmRef) return;
    confirmRef.current = confirm;
    return () => {
      if (confirmRef.current === confirm) confirmRef.current = null;
    };
  });

  const selectSv = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    changeHsv({ ...hsv, s: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)), v: Math.max(0, Math.min(1, 1 - (e.clientY - box.top) / box.height)) });
  };

  const swatch = (c: HexColor, name: string) => (
    <button key={c} type="button" className="color-swatch" style={{ background: c }} aria-label={`${name} ${c}`} aria-pressed={c === color} onClick={() => choose(c)}>{c === color && <CheckIcon size={13} />}</button>
  );

  const opacityPct = opacity ? Math.round(opacity.value * 100) : 100;

  return (
    <Popover data-chart-control="" anchor={trigger} solid minTop={belowTopbar} onClose={(reason) => (reason === "escape" ? revert() : confirm())} role="dialog" aria-modal="false" aria-labelledby={`${id}-title`} className="color-popover"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); revert(); }
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          if (e.target instanceof Element && e.target.closest(SELF_ENTER_CONTROL) !== null) return;
          if (e.target instanceof HTMLInputElement && e.target.type === "text" && !valid) return;
          e.preventDefault();
          e.stopPropagation();
          confirm();
        }
        if (e.key === "Tab") {
          const nodes = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled),input:not(:disabled),[tabindex='0']")].filter((n) => n.tabIndex >= 0 && n.getClientRects().length > 0);
          const first = nodes[0]; const last = nodes.at(-1);
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
          e.stopPropagation();
        }
      }}>
      <div className="color-picker-head">
        <h3 id={`${id}-title`}>{label}</h3>
        <div className="color-picker-head-actions">
          {toggle && (
            <Switch ariaLabel={toggle.label} checked={toggle.checked} className="draw-switch" onChange={(checked) => { dirtyAny.current = true; toggle.onChange(checked); }} />
          )}
          <button type="button" className="icon-btn" aria-label="색상 선택 닫기" onClick={confirm}><CloseIcon size={14} /></button>
        </div>
      </div>
      <div className="color-picker-tabs" role="tablist" aria-label="색상 선택 방식" onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setCustom(!custom); e.currentTarget.querySelector<HTMLElement>(custom ? "[data-tab=palette]" : "[data-tab=custom]")?.focus(); } }}>
        <button type="button" data-tab="palette" id={`${id}-palette-tab`} role="tab" aria-selected={!custom} aria-controls={`${id}-palette`} tabIndex={custom ? -1 : 0} onClick={() => setCustom(false)}>기본 색상</button>
        <button type="button" data-tab="custom" id={`${id}-custom-tab`} role="tab" aria-selected={custom} aria-controls={`${id}-custom`} tabIndex={custom ? 0 : -1} onClick={() => setCustom(true)}>사용자 지정</button>
      </div>
      {custom ? (
        <div id={`${id}-custom`} role="tabpanel" aria-labelledby={`${id}-custom-tab`}>
          <div className="color-sv" style={{ backgroundColor: hsvToHex({ h: hsv.h, s: 1, v: 1 }) }} role="group" tabIndex={0} aria-label="채도와 밝기. 화살표로 조절" onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); selectSv(e); }} onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) selectSv(e); }} onPointerUp={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }} onKeyDown={(e) => {
            const step = e.shiftKey ? 0.1 : 0.01;
            if (e.key === "ArrowLeft") changeHsv({ ...hsv, s: Math.max(0, hsv.s - step) });
            else if (e.key === "ArrowRight") changeHsv({ ...hsv, s: Math.min(1, hsv.s + step) });
            else if (e.key === "ArrowUp") changeHsv({ ...hsv, v: Math.min(1, hsv.v + step) });
            else if (e.key === "ArrowDown") changeHsv({ ...hsv, v: Math.max(0, hsv.v - step) });
            else return;
            e.preventDefault(); e.stopPropagation();
          }}><i style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} /></div>
          <input type="range" className="color-hue" aria-label="색조" min={0} max={359} value={hsv.h} onChange={(e) => changeHsv({ ...hsv, h: Number(e.target.value) })} />
          <label className="color-hex">HEX<input type="text" aria-label="HEX" value={text} maxLength={7} spellCheck={false} aria-invalid={!valid} aria-describedby={!valid ? `${id}-error` : undefined} onChange={(e) => { setText(e.target.value); const c = normalizeHex(e.target.value); if (c) { setHsv(hexToHsv(c)); emitColor(c); } }} onBlur={() => { if (valid) setText(color); }} /><i style={{ background: color }} /></label>
          {!valid && <p id={`${id}-error`} role="alert" className="mt-2 text-xs text-danger"># 뒤에 6자리 색상 코드를 입력하세요.</p>}
        </div>
      ) : <div id={`${id}-palette`} role="tabpanel" aria-labelledby={`${id}-palette-tab`}><ColorGrid label="기본 색상" selected={color} onChoose={choose} /></div>}
      {opacity && (
        <div className="color-opacity-row">
          <span>불투명도</span>
          <input type="range" aria-label={`${label} 불투명도`} min={Math.round((opacity.min ?? 0) * 100)} max={Math.round((opacity.max ?? 1) * 100)} step={1} value={opacityPct} onChange={(e) => { dirtyAny.current = true; opacity.onChange(Number(e.target.value) / 100); }} />
          <output>{opacityPct}%</output>
        </div>
      )}
      <div className="color-recent"><span>최근</span><div className="color-grid" aria-label="최근 쓴 색상">{recent.length ? recent.map((c) => swatch(c, "최근 색상")) : <p>고른 색이 여기에 모입니다</p>}</div></div>
      <div className="color-picker-sample"><span>선 샘플</span><div><i style={{ background: color, height: width, opacity: opacity ? opacity.value : 1 }} /></div><span>{width} px</span></div>
    </Popover>
  );
}
