import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { MAX_WINDOWS, WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { PlusIcon, SearchIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { highlight, normalizeQuery } from "../search/highlight";
import { belowTopbar } from "../../ui/position";
import { Kbd } from "../ui/Kbd";
import { focusWithoutActivation } from "./focus";
import { addWindow, CHART_LIMIT_REASON, WINDOW_LIMIT_REASON, workspaceRoom } from "./manage";
import { pourIntoTab } from "./pourIntoTab";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { filterWindowKindGroups } from "./windowPalette";
import "./addWindow.css";

type ActionMenuItem = Extract<MenuItem, { kind: "action" }>;

interface PaletteState {
  readonly counts: ReadonlyMap<WindowKind, number>;
  readonly blockedReason: (kind: WindowKind) => string | undefined;
  readonly limitNoticeId: string;
  readonly query: string;
  readonly firstMatch: WindowKind | undefined;
  readonly targetGroup: string;
}

function kindItem(kind: WindowKind, { counts, blockedReason, limitNoticeId, query, firstMatch, targetGroup }: PaletteState): ActionMenuItem {
  const { name } = WINDOW_KINDS[kind];
  const { Icon } = WINDOW_KIND_VIEWS[kind];
  const count = counts.get(kind) ?? 0;
  const reason = blockedReason(kind);
  return {
    kind: "action",
    icon: <Icon size={16} />,
    label: name,
    shownLabel: highlight(name, query).map(({ text, match }, index) => match ? <mark key={index}>{text}</mark> : text),
    meta: count > 0 && <span className="window-palette-count"><span className="sr-only"> 열린 창 </span>{count}</span>,
    mark: name,
    rest: kind === firstMatch,
    title: reason,
    disabled: reason !== undefined,
    describedBy: reason === undefined ? undefined : limitNoticeId,
    keepOpen: (event) => event.shiftKey,
    onSelect: (event) => {
      const from = event?.currentTarget.getBoundingClientRect();
      const id = addWindow(kind, workspaceRoom(), targetGroup);
      if (!id) return;
      if (from) pourIntoTab(from, id);
      if (!event?.shiftKey) {
        requestAnimationFrame(() => focusWithoutActivation(document.getElementById(`window-tab-${id}`)));
      }
    },
  };
}

function AddWindowMenuList({ root, targetGroup, onPoint, onClose }: { root: RefObject<HTMLDivElement | null>; targetGroup: string; onPoint(name: string | null): void; onClose(): void }) {
  const windows = useLayoutStore((s) => s.layout.windows);
  const [query, setQuery] = useState("");
  const limitNoticeId = useId();
  const counts = new Map<WindowKind, number>();
  for (const window of windows) {
    counts.set(window.kind, (counts.get(window.kind) ?? 0) + 1);
  }
  const windowsFull = windows.length >= MAX_WINDOWS;
  const chartsFull = (counts.get("chart") ?? 0) >= WINDOW_KINDS.chart.maxCount;
  const limitNotice = windowsFull ? WINDOW_LIMIT_REASON : chartsFull ? CHART_LIMIT_REASON : undefined;
  const blockedReason = (kind: WindowKind) => windowsFull || kind === "chart" ? limitNotice : undefined;

  const groups = filterWindowKindGroups(query);
  const normalized = normalizeQuery(query);
  const firstMatch = normalized === "" ? undefined : groups.flatMap((group) => group.kinds).find((kind) => blockedReason(kind) === undefined);
  const palette: PaletteState = { counts, blockedReason, limitNoticeId, query: normalized, firstMatch, targetGroup };
  const items: MenuItem[] = groups.map((group) => ({
    kind: "group",
    label: group.label,
    labelShown: true,
    items: group.kinds.map((kind) => kindItem(kind, palette)),
  }));

  return (
    <Menu
      label="창 더하기"
      root={root}
      items={items}
      columns={2}
      className="window-palette"
      minTop={belowTopbar}
      header={<span className="window-palette-lens" aria-hidden="true"><SearchIcon size={14} /></span>}
      filter={{
        label: "창 종류 찾기",
        placeholder: "창 종류 찾기 · 초성도 됩니다",
        value: query,
        onChange: setQuery,
      }}
      onMark={onPoint}
      onClose={onClose}
    >
      {items.length === 0 && (
        <div className="window-palette-empty">
          &ldquo;{query.trim()}&rdquo;에 맞는 창 종류가 없습니다
        </div>
      )}
      <div className="window-palette-foot">
        {limitNotice === undefined
          ? <><Kbd>Shift</Kbd><span>누른 채 고르면 열어 둠</span></>
          : <span id={limitNoticeId} className="window-palette-limit">{limitNotice}</span>}
      </div>
    </Menu>
  );
}

function AddingName({ name }: { name: string }) {
  const label = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = label.current;
    const group = node?.closest(".dock-group");
    if (!node || !group) return;
    const room = group.getBoundingClientRect().right - node.getBoundingClientRect().left;
    node.style.setProperty("--add-room", `calc(${room}px - var(--s2))`);
  });
  return <span ref={label} className="dock-add-name" aria-hidden="true">{name}</span>;
}

export function AddWindowMenu({ targetGroup, open, onOpenChange }: { targetGroup: string; open: boolean; onOpenChange(open: boolean): void }) {
  const root = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  useLayoutEffect(() => setPlaced(true), []);
  return (
    <div ref={root} className="contents">
      <button
        type="button"
        className="dock-add aria-expanded:bg-accent-soft aria-expanded:text-text"
        aria-label="이 묶음에 창 더하기"
        aria-haspopup="menu"
        aria-expanded={open}
        title={open ? undefined : "창 더하기"}
        onClick={() => onOpenChange(!open)}
      >
        {open && adding !== null && <AddingName key={adding} name={adding} />}
        <PlusIcon size={14} />
      </button>
      {open && placed && <AddWindowMenuList root={root} targetGroup={targetGroup} onPoint={setAdding} onClose={() => onOpenChange(false)} />}
    </div>
  );
}
