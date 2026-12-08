import { useSyncExternalStore } from "react";
import { appliedThemeMode, chooseThemeMode, DEFAULT_THEME_MODE, subscribeTheme, THEME_MODE_OPTIONS } from "../../persist/theme";
import { Segmented } from "../ui/Segmented";

export function ThemeSection() {
  const mode = useSyncExternalStore(subscribeTheme, () => appliedThemeMode(), () => DEFAULT_THEME_MODE);
  return (
    <section aria-label="화면 색상" className="sys-section sys-section-loose border-t border-line bg-transparent">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-m font-semibold">색상 모드</h3>
          <p className="text-s text-text-2">어두운 화면과 밝은 화면을 고릅니다. 이 브라우저에만 저장됩니다</p>
        </div>
        <Segmented label="색상 모드" options={THEME_MODE_OPTIONS} value={mode} onChange={chooseThemeMode} />
      </div>
    </section>
  );
}
