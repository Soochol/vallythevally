import type { HeatmapSection } from "./HeatmapPage";

export function EmptyThemeList({ sections, onOpen }: { sections: readonly HeatmapSection[]; onOpen(themeId: string): void }) {
  if (sections.length === 0) return null;
  return (
    <p className="hm-atlas-empty-list" role="note">
      <span>종목이 없는 테마: </span>
      {sections.map((section, index) => (
        <span key={section.key}>
          {index > 0 && ", "}
          <button type="button" className="hm-atlas-empty-link" data-zoom-trigger={section.key} onClick={() => onOpen(section.key)}>
            {section.title}
          </button>
        </span>
      ))}
    </p>
  );
}
