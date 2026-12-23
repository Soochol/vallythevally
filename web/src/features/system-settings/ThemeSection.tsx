import { type KeyboardEvent, useRef } from "react";
import { rovingIndex } from "../ui/roving";
import { chooseThemeMode, THEME_MODE_OPTIONS, type ThemeMode } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { ThemeThumbnail } from "../ui/ThemeThumbnail";
import "./screen-tab.css";

export function ThemeSection() {
  const mode = useThemeMode();
  const options = useRef<Partial<Record<ThemeMode, HTMLButtonElement | null>>>({});

  const choose = (next: ThemeMode) => {
    chooseThemeMode(next);
    options.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const index = rovingIndex(THEME_MODE_OPTIONS.length, THEME_MODE_OPTIONS.findIndex((option) => option.value === mode), event.key);
    if (index === null) return;
    event.preventDefault();
    choose(THEME_MODE_OPTIONS[index]!.value);
  };

  return (
    <section aria-label="화면 색상" className="sys-screen-control sys-screen-card">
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
