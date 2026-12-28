import type { Locator, Page } from "@playwright/test";
import { expect } from "./harness";
import { tokenColor } from "./window-probes";

export interface LadderCurrentTokens {
  readonly raised: string;
  readonly upSoft: string;
  readonly downSoft: string;
  readonly up: string;
  readonly down: string;
  readonly text2: string;
}

export async function ladderCurrentTokens(page: Page): Promise<LadderCurrentTokens> {
  const [raised, upSoft, downSoft, up, down, text2] = await Promise.all([
    tokenColor(page, "--raised"),
    tokenColor(page, "--up-soft"),
    tokenColor(page, "--down-soft"),
    tokenColor(page, "--up"),
    tokenColor(page, "--down"),
    tokenColor(page, "--text-2"),
  ]);
  return { raised, upSoft, downSoft, up, down, text2 };
}

export async function expectLadderCurrentStyle(
  root: Page | Locator,
  tokens: LadderCurrentTokens,
  expected: { readonly price: number; readonly side: "ask" | "bid"; readonly tone: "up" | "down" | "flat" },
): Promise<void> {
  const sideBg = expected.side === "ask" ? tokens.downSoft : tokens.upSoft;
  const borderColor = expected.tone === "up" ? tokens.up : expected.tone === "down" ? tokens.down : tokens.text2;
  const currentRow = root.locator(".mw-lr[data-current]");
  const current = currentRow.locator(".mw-px");
  const neighbor = root.locator(`.mw-lr[data-side=${expected.side}]:not([data-empty], [data-current]) .mw-px`).first();
  const box = root.locator(".mw-current-box");

  await expect(currentRow).toHaveAttribute("data-price", String(expected.price));
  await expect(current).not.toHaveCSS("background-color", tokens.raised);
  await expect(neighbor).toHaveCSS("background-color", sideBg);
  await expect(current).toHaveCSS("background-color", sideBg);
  await expect(current).toHaveCSS("font-weight", "600");
  await expect(box).toHaveCSS("border-radius", await box.evaluate((element) => getComputedStyle(element).getPropertyValue("--r-s").trim()));
  await expect(box).toHaveCSS("box-shadow", `${borderColor} 0px 0px 0px 1px inset`);
}
