import type { NavigateFunction } from "react-router";
import { WINDOW_KINDS, WINDOW_KIND_LIST } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { touchWindow } from "../../stores/activeWindow";
import { passVisitorGate } from "../../stores/visitorGate";
import { CogIcon, SparkIcon } from "../../ui/icons";
import { pathOfPage, RAIL_PAGES } from "../page-rail/pages";
import { PAGE_ICONS } from "../search/commands";
import { openSystemSettings } from "../system-settings/open";
import { addWindow, workspaceRoom } from "../workspace/manage";
import { WINDOW_KIND_ICONS, type KindIcon } from "../workspace/windowKindIcons";

export interface ReleasePlace {
  readonly id: string;
  readonly label: string;
  readonly icon: KindIcon;
  readonly desktopOnly: boolean;
  readonly opensDialog?: boolean;
  open(navigate: NavigateFunction): void;
}

const PAGE_PLACES = RAIL_PAGES.filter(({ id }) => id !== "ops").map(({ id, path, label }): ReleasePlace => ({
  id: `page:${id}`,
  label,
  icon: PAGE_ICONS[id],
  desktopOnly: false,
  open: (navigate) => {
    if (passVisitorGate({ page: id })) navigate(path);
  },
}));

const WINDOW_PLACES = WINDOW_KIND_LIST.map((kind): ReleasePlace => ({
  id: `window:${kind}`,
  label: `${WINDOW_KINDS[kind].name} 창`,
  icon: WINDOW_KIND_ICONS[kind],
  desktopOnly: true,
  open: (navigate) => {
    navigate(pathOfPage("workspace"));
    const opened = useLayoutStore.getState().layout.windows.find((window) => window.kind === kind);
    if (opened) touchWindow(opened.id);
    else addWindow(kind, workspaceRoom());
  },
}));

const SETTINGS_PLACE: ReleasePlace = { id: "settings:general", label: "시스템 설정", icon: CogIcon, desktopOnly: false, opensDialog: true, open: () => openSystemSettings("general") };

export const RELEASE_PLACES: readonly ReleasePlace[] = [...PAGE_PLACES, ...WINDOW_PLACES, SETTINGS_PLACE];

export const releasePlace = (id: string | null): ReleasePlace | null => RELEASE_PLACES.find((place) => place.id === id) ?? null;

export const releaseIcon = (id: string | null): KindIcon => releasePlace(id)?.icon ?? SparkIcon;
