import { useEffect, useMemo, useRef, useState } from "react";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import { COPY_KEY_NAME } from "../../lib/copyKey";
import { EmptyState } from "../overlay/State";
import { strongestJointRise } from "./headline";
import type { ListProps } from "./HeatmapList";
import type { HeatmapSection } from "./HeatmapPage";
import { normalizeSearchQuery } from "./search";
import type { HeatmapSettingsPatch } from "./settings";
import { ThemeBoard } from "./ThemeBoard";
import { ThemeDetail, type ThemePanelKind } from "./ThemeDetail";
import { type ListDrag, useVisibleThemes } from "./ThemeRows";
import { useThemeSelection } from "./themeSelection";
import { useThemeWatchContextMenu } from "./ThemeWatchMenu";

interface ThemeStageProps extends ListProps {
  sectors: ReadonlyMap<string, LeadingSector>;
  onChange(patch: HeatmapSettingsPatch): void;
}

const heldRate = (section: HeatmapSection) => section.theme.summary?.weightedRate ?? -Infinity;

function firstShownOf(sections: readonly HeatmapSection[]): HeatmapSection | undefined {
  const together = strongestJointRise(sections.map((section) => section.theme));
  if (together !== null) return sections.find((section) => section.key === together.id);
  return sections.reduce<HeatmapSection | undefined>((best, section) => (best === undefined || heldRate(section) > heldRate(best) ? section : best), undefined);
}

export function ThemeStage({ sections, settings, names, themes, query, edit, sectors, onZoom, onChange }: ThemeStageProps) {
  const selectedId = useThemeSelection((state) => state.themeId);
  const select = useThemeSelection((state) => state.select);
  const [panel, setPanel] = useState<{ kind: ThemePanelKind; themeId: string } | null>(null);
  const [draggingStock, setDraggingStock] = useState(false);
  const map = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ListDrag | null>(null);
  const found = useVisibleThemes(sections, names, settings.sort, query);
  const searching = normalizeSearchQuery(query) !== "";
  const firstShownId = useMemo(() => firstShownOf(sections)?.key, [sections]);
  const selectionMissing = !sections.some((section) => section.key === selectedId);
  const shown = found.find(({ section }) => section.key === (selectionMissing ? firstShownId : selectedId)) ?? found[0];

  useEffect(() => {
    if (selectionMissing && firstShownId !== undefined) select(firstShownId);
  }, [selectionMissing, firstShownId, select]);

  useEffect(() => {
    if (edit.justCreatedId === null) return;
    select(edit.justCreatedId);
    setPanel({ kind: "adding", themeId: edit.justCreatedId });
    edit.clearJustCreated();
  }, [edit, select]);

  const shownId = shown?.section.key ?? null;
  const deleteShown = () => {
    if (shownId === null) return;
    const index = sections.findIndex((section) => section.key === shownId);
    const neighbor = sections[index + 1] ?? sections[index - 1];
    setPanel(null);
    if (neighbor) select(neighbor.key);
    edit.removeTheme(shownId);
  };

  const watchMenu = useThemeWatchContextMenu({
    root: map,
    packAt: (target) => {
      const themeId = target.closest<HTMLElement>("[data-atlas-theme]")?.dataset.atlasTheme;
      const section = sections.find((candidate) => candidate.key === themeId);
      if (section === undefined) return null;
      select(section.key);
      return { name: section.title, codes: section.symbols };
    },
  });

  return (
    <div className="hm-theme-stage">
      <div ref={map} className="hm-stage-map" onContextMenu={watchMenu.onContextMenu}>
        <ThemeBoard
          sections={sections}
          settings={settings}
          names={names}
          query={query}
          sectors={sectors}
          selectedId={shownId}
          dragRef={dragRef}
          edit={edit}
          onSelect={select}
          onStockDragChange={setDraggingStock}
        />
      </div>
      {watchMenu.menu}
      {shown ? (
        <ThemeDetail
          theme={shown}
          sector={sectors.get(shown.section.title)}
          names={names}
          themes={themes}
          searching={searching}
          settings={settings}
          onChange={onChange}
          panel={panel?.themeId === shownId ? panel.kind : null}
          dragRef={dragRef}
          edit={edit}
          onZoom={onZoom}
          onPanel={(kind) => setPanel(kind && { kind, themeId: shown.section.key })}
          onDelete={deleteShown}
          onStockDragChange={setDraggingStock}
        />
      ) : (
        <EmptyState title="조건에 맞는 종목이 없습니다" />
      )}
      {draggingStock && <p className="hm-drag-hint" role="status">지도의 테마에 놓으면 옮기고, {COPY_KEY_NAME}를 누르면 복제</p>}
    </div>
  );
}
