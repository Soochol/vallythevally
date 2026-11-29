import { type KeyboardEvent, useEffect, useRef } from "react";
import { panelDomId, tabDomId } from "../ui/Tabs";
import { rovingIndex } from "../ui/roving";
import { BASKET_LIMIT, type TabId } from "./etfModel";

interface TabItem {
  readonly id: TabId;
  readonly label: string;
}

interface TabGroup {
  readonly id: "market" | "fund" | "compare";
  readonly label: string;
  readonly tabs: readonly TabItem[];
}

export const TAB_GROUPS: readonly TabGroup[] = [
  {
    id: "market",
    label: "시장",
    tabs: [
      { id: "accumulation", label: "동시 매집" },
      { id: "flows", label: "자금 흐름" },
      { id: "reverse", label: "역추적" },
    ],
  },
  {
    id: "fund",
    label: "ETF",
    tabs: [
      { id: "holdings", label: "구성" },
      { id: "history", label: "편입 변경" },
      { id: "shares", label: "좌수·자금" },
      { id: "similar", label: "유사 ETF" },
    ],
  },
  {
    id: "compare",
    label: "비교",
    tabs: [{ id: "overlap", label: "겹침" }],
  },
];

export const TABS: readonly TabItem[] = TAB_GROUPS.flatMap((group) => group.tabs);

export const tabOf = (value: string | null): TabId => TABS.find((tab) => tab.id === value)?.id ?? "holdings";

interface ScopeBarProps {
  tab: TabId;
  basketCount: number;
  railOpen: boolean;
  railId: string;
  onToggleRail: () => void;
  onTab: (tab: TabId) => void;
}

export function ScopeBar({ tab, basketCount, railOpen, railId, onToggleRail, onTab }: ScopeBarProps) {
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const selected = bar.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    if (selected !== null && selected !== undefined && typeof selected.scrollIntoView === "function") {
      selected.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [tab]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") return;
    const buttons = Array.from(bar.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const current = buttons.findIndex((node) => node === document.activeElement);
    const target = rovingIndex(TABS.length, Math.max(0, current), event.key);
    if (target === null) return;
    event.preventDefault();
    buttons[target]?.focus();
    onTab(TABS[target]!.id);
  };

  return (
    <div className="etf-scope-bar">
      <button
        type="button"
        className="btn btn-sm etf-rail-toggle"
        aria-pressed={railOpen}
        aria-controls={railId}
        onClick={onToggleRail}
      >
        목록
      </button>
      <div ref={bar} role="tablist" aria-label="ETF 상세" className="etf-scope-tabs" onKeyDown={onKeyDown}>
        {TAB_GROUPS.map((group) => {
          const active = group.tabs.some((item) => item.id === tab);
          return (
            <div
              key={group.id}
              role="presentation"
              className="etf-scope-group"
              data-group={group.id}
              data-active={active ? "true" : undefined}
            >
              <span className="etf-scope-group-label" aria-hidden="true">
                {group.label}
              </span>
              {group.tabs.map((item) => {
                const selected = item.id === tab;
                return (
                  <button
                    key={item.id}
                    id={tabDomId("etf", item.id)}
                    type="button"
                    role="tab"
                    className="etf-scope-tab"
                    aria-selected={selected}
                    aria-controls={panelDomId("etf", item.id)}
                    aria-label={item.label}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => onTab(item.id)}
                  >
                    <span>{item.label}</span>
                    {item.id === "overlap" && (
                      <span className="etf-scope-tag" aria-hidden="true">
                        {basketCount}/{BASKET_LIMIT}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
