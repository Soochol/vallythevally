import type { Locator, Page } from "@playwright/test";

export const painted = (page: Page, hex: string, opacity: number) => page.evaluate(([color, alpha]) => {
  const shot = window.chartProbe.chart.takeScreenshot(true, false);
  const { data } = shot.getContext("2d")!.getImageData(0, 0, shot.width, shot.height);
  const seen = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    const key = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const swatch = document.createElement("canvas").getContext("2d")!;
  swatch.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--chart-bg");
  swatch.fillRect(0, 0, 1, 1);
  const ground = swatch.getImageData(0, 0, 1, 1).data;
  const target = [0, 1, 2].map((channel) => {
    const under = ground[channel]!;
    const over = parseInt(color.slice(1 + channel * 2, 3 + channel * 2), 16);
    return under + (over - under) * alpha;
  });
  let count = 0;
  for (const [key, pixels] of seen) if ([16, 8, 0].every((shift, channel) => Math.abs(((key >> shift) & 255) - target[channel]!) <= 2)) count += pixels;
  return count;
}, [hex, opacity] as const);

export async function choose(detail: Locator, section: string, open: string | null, label: string, swatch: RegExp): Promise<string> {
  const region = detail.getByRole("region", { name: section, exact: true });
  if (open) await region.getByRole("button", { name: open }).click();
  await region.locator(".drop-bud-open").click();
  const table = region.page().getByRole("group", { name: label, exact: true });
  const cellButton = table.getByRole("button", { name: swatch });
  const hex = (await cellButton.getAttribute("aria-label"))!.split(" ").at(-1)!;
  await cellButton.click();
  await region.locator(".drop-bud-open").click();
  return hex;
}
