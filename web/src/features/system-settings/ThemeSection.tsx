import { chooseThemeMode, THEME_MODE_OPTIONS } from "../../persist/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { SettingsChoice } from "./SettingsChoice";
import "./screen-tab.css";

const THEME_LABEL = "색상 모드";

export function ThemeSection() {
  const mode = useThemeMode();
  return (
    <section aria-label="화면 색상" className="sys-screen-row">
      <div className="sys-screen-row-text">
        <h4>{THEME_LABEL}</h4>
      </div>
      <SettingsChoice label={THEME_LABEL} options={THEME_MODE_OPTIONS} value={mode} onChange={chooseThemeMode} />
    </section>
  );
}
