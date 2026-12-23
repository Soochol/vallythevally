import { chooseThemeMode, type ThemeMode } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { MoonIcon, SunIcon } from "../../ui/icons";

const SWITCH_FROM = {
  dark: { next: "light", label: "화이트", Glyph: SunIcon },
  light: { next: "dark", label: "다크", Glyph: MoonIcon },
} as const satisfies Record<ThemeMode, { next: ThemeMode; label: string; Glyph: typeof SunIcon }>;

export function ThemeToggle() {
  const { next, label, Glyph } = SWITCH_FROM[useThemeMode()];
  const name = `${label} 모드로 바꾸기`;
  return (
    <button type="button" className="page-rail-item page-rail-theme" aria-label={name} title={name} data-hover-tooltip="icon" onClick={() => chooseThemeMode(next)}>
      <Glyph size={20} />
      <span className="sr-only">{label}</span>
    </button>
  );
}
