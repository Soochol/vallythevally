import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { listGroups } from "../../layout/dock/tree";
import { isSingleton, MAX_WINDOWS, WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import { fittedDock, useLayoutStore } from "../../stores/layout";
import { PlusIcon } from "../icons";
import { creatableWindowKinds, refreshAccountSources, useHasAccountSource } from "../portfolio/accountSource";
import { Menu, type MenuItem } from "../menu/Menu";
import { belowTopbar } from "../overlay/position";
import { Kbd } from "../ui/Kbd";
import { focusWithoutActivation } from "./focus";
import { KIND_ICONS } from "./kindIcons";
import { addWindow, CHART_LIMIT_REASON, WINDOW_LIMIT_REASON, workspaceRoom } from "./manage";
import { filterWindowKindGroups, LINK_ROLE_DISPLAY } from "./windowPalette";

type ActionMenuItem = Extract<MenuItem, { kind: "action" }>;

function kindItem(
  kind: WindowKind,
  count: number,
  windowCount: number,
  limitNoticeId: string,
  targetGroup?: string,
): ActionMenuItem {
  const { name, maxCount, link } = WINDOW_KINDS[kind];
  const Icon = KIND_ICONS[kind];
  const linkDisplay = LINK_ROLE_DISPLAY[link];
  const singleton = isSingleton(kind);
  const chartFull = kind === "chart" && count >= maxCount;
  const totalBlocked = windowCount >= MAX_WINDOWS && (!singleton || count === 0);
  const blockedReason = chartFull ? CHART_LIMIT_REASON : totalBlocked ? WINDOW_LIMIT_REASON : undefined;
  const hint = kind === "chart"
    ? `${count}/${maxCount}`
    : count > 0
      ? (singleton ? "열려 있음" : `${count}개 열림`)
      : undefined;
  const defaultTitle = singleton && count > 0
    ? "이미 열려 있습니다. 고르면 앞으로 올립니다"
    : (linkDisplay.description || undefined);
  return {
    kind: "action",
    icon: <Icon size={20} />,
    meta: linkDisplay.glyph ? (
      <span className="window-palette-link" aria-hidden="true" title={linkDisplay.description}>
        {linkDisplay.glyph}
      </span>
    ) : undefined,
    label: name,
    title: blockedReason ?? defaultTitle,
    disabled: blockedReason !== undefined,
    disabledReason: chartFull ? CHART_LIMIT_REASON : undefined,
    describedBy: !chartFull && totalBlocked ? limitNoticeId : undefined,
    hint,
    keepOpen: (event) => event.shiftKey,
    onSelect: (event) => {
      const id = addWindow(kind, workspaceRoom(), targetGroup);
      if (targetGroup && id && !event?.shiftKey) {
        requestAnimationFrame(() => focusWithoutActivation(document.getElementById(`window-tab-${id}`)));
      }
    },
  };
}

function AddWindowMenuList({ root, targetGroup, onClose }: { root: RefObject<HTMLDivElement | null>; targetGroup?: string; onClose(): void }) {
  const layout = useLayoutStore((s) => s.layout);
  const windows = layout.windows;
  const [query, setQuery] = useState("");
  const limitNoticeId = useId();
  const counts = new Map<WindowKind, number>();
  for (const window of windows) {
    counts.set(window.kind, (counts.get(window.kind) ?? 0) + 1);
  }

  const accountSource = useHasAccountSource();
  useEffect(() => {
    void refreshAccountSources();
  }, []);
  const groups = filterWindowKindGroups(query, creatableWindowKinds(accountSource));
  const items: MenuItem[] = groups.map((group) => ({
    kind: "group",
    label: group.label,
    labelShown: true,
    items: group.kinds.map((kind) => kindItem(kind, counts.get(kind) ?? 0, windows.length, limitNoticeId, targetGroup)),
  }));

  const atWindowLimit = windows.length >= MAX_WINDOWS;
  const targetGroupIndex = targetGroup
    ? listGroups(fittedDock(layout).root).findIndex((group) => group.id === targetGroup)
    : -1;
  const targetHeader = targetGroup ? (
    <div className="window-palette-target" data-palette-target="">
      <PlusIcon size={12} />
      <span>{targetGroupIndex >= 0 ? `묶음 ${targetGroupIndex + 1}에 탭으로 더하기` : "이 묶음에 탭으로 더하기"}</span>
    </div>
  ) : undefined;

  return (
    <Menu
      label="창 더하기"
      root={root}
      items={items}
      columns={3}
      className="window-palette"
      minTop={belowTopbar}
      header={targetHeader}
      filter={{
        label: "창 종류 찾기",
        placeholder: "창 종류 찾기 · 초성도 됩니다",
        value: query,
        onChange: setQuery,
      }}
      onClose={onClose}
    >
      {items.length === 0 && (
        <div className="window-palette-empty">
          &ldquo;{query.trim()}&rdquo;에 맞는 창 종류가 없습니다
        </div>
      )}
      {atWindowLimit && <div id={limitNoticeId} className="window-palette-limit">{WINDOW_LIMIT_REASON}</div>}
      <div className="window-palette-foot">
        <span className="window-palette-foot-group">
          <span className="window-palette-dots" aria-hidden="true">
            <i className="window-palette-dot" data-link="a" />
            <i className="window-palette-dot" data-link="b" />
          </span>
          <span>연동 색</span>
        </span>
        <span>↙ 종목을 따름</span>
        <span>↗ 종목을 보냄</span>
        <span className="window-palette-shift">
          <Kbd variant="box">Shift</Kbd>
          <span>누른 채 고르면 열어 둠</span>
        </span>
      </div>
    </Menu>
  );
}

export function AddWindowMenu({ targetGroup }: { targetGroup?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div ref={root} className="contents">
      <button
        type="button"
        className={targetGroup ? "dock-add aria-expanded:bg-accent-soft aria-expanded:text-accent" : "ws-add"}
        aria-label={targetGroup ? "이 묶음에 창 더하기" : "창 더하기"}
        aria-haspopup="menu"
        aria-expanded={open}
        title="창 더하기"
        onClick={() => setOpen((now) => !now)}
      >
        <PlusIcon size={targetGroup ? 14 : 15} />
        {!targetGroup && <span className="max-xl:hidden">창</span>}
      </button>
      {open && <AddWindowMenuList root={root} targetGroup={targetGroup} onClose={() => setOpen(false)} />}
    </div>
  );
}
