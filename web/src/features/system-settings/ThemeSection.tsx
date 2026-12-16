import { type KeyboardEvent, useRef } from "react";
import { chooseThemeMode, THEME_MODE_OPTIONS, type ThemeMode } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import "./screen-tab.css";

const CANDLES = [
  { x: 12, y: 34, h: 14, up: false },
  { x: 20, y: 28, h: 16, up: true },
  { x: 28, y: 30, h: 10, up: false },
  { x: 36, y: 20, h: 18, up: true },
  { x: 44, y: 16, h: 12, up: true },
  { x: 52, y: 22, h: 14, up: false },
  { x: 60, y: 14, h: 18, up: true },
] as const;

const BOOK_LINES = [0, 1, 2, 3, 4] as const;

function ThemeThumbnail({ mode }: { mode: ThemeMode }) {
  return (
    <span data-theme={mode} className="sys-theme-thumb">
      <svg viewBox="0 0 120 64" aria-hidden="true">
        <rect className="sys-thumb-bg" width="120" height="64" />
        <rect className="sys-thumb-panel" x="5" y="5" width="66" height="54" rx="2" />
        <rect className="sys-thumb-panel" x="75" y="5" width="40" height="54" rx="2" />
        {CANDLES.map(({ x, y, h, up }) => (
          <g key={x} className={up ? "sys-thumb-up" : "sys-thumb-down"}>
            <rect x={x} y={y} width="5" height={h} />
            <rect x={x + 2} y={y - 4} width="1" height={h + 8} />
          </g>
        ))}
        {BOOK_LINES.map((line) => (
          <g key={line}>
            <rect className="sys-thumb-text" x="79" y={11 + line * 10} width="14" height="3" />
            <rect className={line % 2 === 1 ? "sys-thumb-up" : "sys-thumb-down"} x="100" y={11 + line * 10} width="11" height="3" />
          </g>
        ))}
      </svg>
    </span>
  );
}

const STEP_BY_KEY: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function ThemeSection() {
  const mode = useThemeMode();
  const options = useRef<Partial<Record<ThemeMode, HTMLButtonElement | null>>>({});

  const choose = (next: ThemeMode) => {
    chooseThemeMode(next);
    options.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = STEP_BY_KEY[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const index = THEME_MODE_OPTIONS.findIndex((option) => option.value === mode);
    const next = THEME_MODE_OPTIONS[(index + step + THEME_MODE_OPTIONS.length) % THEME_MODE_OPTIONS.length];
    if (next !== undefined) choose(next.value);
  };

  return (
    <section aria-label="화면 색상" className="sys-screen-control">
      <h3 className="sys-screen-title">색상 모드</h3>
      <div role="radiogroup" aria-label="색상 모드" className="sys-theme-options" onKeyDown={onKeyDown}>
        {THEME_MODE_OPTIONS.map((option) => (
          <button
            key={option.value}
            ref={(element) => {
              options.current[option.value] = element;
            }}
            type="button"
            role="radio"
            aria-checked={mode === option.value}
            tabIndex={mode === option.value ? 0 : -1}
            className="sys-theme-option"
            onClick={() => choose(option.value)}
          >
            <ThemeThumbnail mode={option.value} />
            {option.label}
          </button>
        ))}
      </div>
    </section>
  );
}
