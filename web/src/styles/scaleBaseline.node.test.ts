import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { formatScaleBaseline, isScaledSource, measureScaleBaseline, splitScaleBaseline } from "./scaleRules";

const SOURCE_FOLDER = new URL("../", import.meta.url);
const BASELINE_FILE = /(?:^|\/)scale-baseline\.json$|^styles\/scale-baseline\/[^/]+\.json$/;

const sourcePaths = async () => (await readdir(SOURCE_FOLDER, { recursive: true })).map((path) => path.replaceAll("\\", "/"));

async function scaledSources(relativePaths: readonly string[]) {
  const kept = relativePaths.filter((path) => isScaledSource(`/src/${path}`));
  return Promise.all(kept.map(async (path) => ({ path: `/src/${path}`, text: await readFile(new URL(path, SOURCE_FOLDER), "utf8") })));
}

it.skipIf(process.env.WRITE_SCALE_BASELINE !== "1")("척도 기준 파일을 실측으로 다시 만든다", async () => {
  const relativePaths = await sourcePaths();
  const areas = splitScaleBaseline(measureScaleBaseline(await scaledSources(relativePaths)));
  const emptied = relativePaths.filter((path) => BASELINE_FILE.test(path) && !(`/src/${path}` in areas));
  await Promise.all(emptied.map((path) => rm(new URL(path, SOURCE_FOLDER))));
  for (const [file, baseline] of Object.entries(areas)) {
    const url = new URL(file.slice("/src/".length), SOURCE_FOLDER);
    await mkdir(new URL("./", url), { recursive: true });
    await writeFile(url, formatScaleBaseline(baseline));
  }
  expect(Object.keys(areas).length).toBeGreaterThan(0);
});
