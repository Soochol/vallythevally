import { chooseThemeMode, type ThemeMode } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { ThemeGlyph } from "./railGlyphs";

const SWITCH_FROM = {
  dark: { next: "light", label: "화이트" },
  light: { next: "dark", label: "다크" },
} as const satisfies Record<ThemeMode, { next: ThemeMode; label: string }>;

export function ThemeToggle() {
  const { next, label } = SWITCH_FROM[useThemeMode()];
  const name = `${label} 모드로 바꾸기`;
  return (
    <button type="button" className="page-rail-item page-rail-theme" aria-label={name} title={name} data-hover-tooltip="icon" onClick={() => chooseThemeMode(next)}>
      <ThemeGlyph />
      <span className="sr-only">{label}</span>
    </button>
  );
}
