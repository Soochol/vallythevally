import type { Locator, Page } from "@playwright/test";
import { DENSITY_SCALE, DENSITY_STORAGE_KEY, type Density } from "../src/persist/density";
import { expect } from "./harness";

export const ALL_DENSITIES: readonly Density[] = DENSITY_SCALE.map((spec) => spec.value);

export interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const tokenColor = (page: Page, token: string): Promise<string> =>
  page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

export const rectsOf = (target: Locator): Promise<Edges> =>
  target.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
  });

export const sizeWindow = (win: Locator, width: number, height?: number) =>
  win.evaluate(
    (el, [w, h]) => {
      const target = el as HTMLElement;
      target.style.flex = "none";
      target.style.width = `${w}px`;
      target.style.maxWidth = `${w}px`;
      if (h === undefined) return;
      target.style.height = `${h}px`;
      target.style.maxHeight = `${h}px`;
    },
    [width, height] as const,
  );

export async function applyDensity(page: Page, density: Density) {
  await page.evaluate(
    ([key, value]) => {
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
    },
    [DENSITY_STORAGE_KEY, density] as const,
  );
  await expect(page.locator("html")).toHaveAttribute("data-density", density);
}
