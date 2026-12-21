// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ChatAvatar } from "./ChatAvatar";
import { LevelBadge } from "./LevelBadge";

resetDomAfterEach();

describe("ChatAvatar & LevelBadge", () => {
  it("renders 40 volume ring bars with exact lit counts and tier attributes for levels 7, 16, 28, 37, 50", () => {
    installDomShims();
    const cases = [
      { level: 7, tier: "1", lit: 28 },
      { level: 16, tier: "2", lit: 24 },
      { level: 28, tier: "3", lit: 32 },
      { level: 37, tier: "4", lit: 28 },
      { level: 50, tier: "5", lit: 40 },
    ] as const;

    for (const item of cases) {
      const { container, unmount } = render(
        <ChatAvatar accountId="acct-user-1" level={item.level} showLevelPill />,
      );
      const root = container.querySelector(".ch-av")!;
      expect(root.getAttribute("data-level-tier")).toBe(item.tier);
      const bars = container.querySelectorAll(".ch-av-bar");
      const dimBars = container.querySelectorAll('.ch-av-bar[data-off="true"]');
      expect(bars).toHaveLength(40);
      expect(bars.length - dimBars.length).toBe(item.lit);
      const pill = container.querySelector(".lv-pill");
      expect(pill?.textContent).toBe(String(item.level));
      expect(pill?.getAttribute("data-level-tier")).toBe(item.tier);
      unmount();
    }
  });

  it("renders no volume ring bars and no level pill for operators, withdrawn users, or null levels", () => {
    installDomShims();
    const cases = [
      <ChatAvatar key="op" accountId="acct-op" isOperator level={50} showLevelPill />,
      <ChatAvatar key="withdrawn" accountId={null} level={20} showLevelPill />,
      <ChatAvatar key="null-lv" accountId="acct-1" level={null} showLevelPill />,
    ];

    for (const element of cases) {
      const { container, unmount } = render(element);
      const root = container.querySelector(".ch-av")!;
      expect(root.getAttribute("data-level-tier")).toBeNull();
      expect(container.querySelectorAll(".ch-av-bar")).toHaveLength(0);
      expect(container.querySelector(".lv-pill")).toBeNull();
      unmount();
    }
  });

  it("LevelBadge renders Lv.N for regular accounts and returns null for operators or null levels", () => {
    installDomShims();
    const regular = render(<LevelBadge level={28} />);
    expect(regular.container.textContent).toBe("Lv.28");
    expect(regular.container.querySelector(".lv-pill")?.getAttribute("data-level-tier")).toBe("3");
    regular.unmount();

    const op = render(<LevelBadge level={50} isOperator />);
    expect(op.container.textContent).toBe("");
    op.unmount();

    const empty = render(<LevelBadge level={null} />);
    expect(empty.container.textContent).toBe("");
    empty.unmount();
  });
});
