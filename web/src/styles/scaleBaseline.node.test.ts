import { readdir, readFile, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { measureScaleBaseline, SCALE_RULES } from "./scaleRules";

const SOURCE_FOLDER = new URL("../", import.meta.url);
const SCALED_SOURCE = /\.(?:css|ts|tsx)$/;
const EXCLUDED_SOURCE = /\.test\.tsx?$|^styles\/(?:[^/]+\.ts|tokens\.css)$/;

async function scaledSources() {
  const relativePaths = (await readdir(SOURCE_FOLDER, { recursive: true })).map((path) => path.replaceAll("\\", "/"));
  const kept = relativePaths.filter((path) => SCALED_SOURCE.test(path) && !EXCLUDED_SOURCE.test(path));
  return Promise.all(kept.map(async (path) => ({ path: `/src/${path}`, text: await readFile(new URL(path, SOURCE_FOLDER), "utf8") })));
}

it.skipIf(process.env.WRITE_SCALE_BASELINE !== "1")("척도 기준 파일을 실측으로 다시 만든다", async () => {
  const measured = measureScaleBaseline(await scaledSources());
  const lines = Object.keys(measured)
    .sort((a, b) => a.localeCompare(b))
    .map((path) => {
      const counts = measured[path] ?? {};
      const fields = SCALE_RULES.filter((rule) => counts[rule] !== undefined).map((rule) => `"${rule}":${counts[rule]}`);
      return `  "${path}": {${fields.join(",")}},`;
    });
  const text = `import type { ScaleBaseline } from "./scaleRules";\n\nexport const SCALE_BASELINE: ScaleBaseline = {\n${lines.join("\n")}\n};\n`;
  await writeFile(new URL("./scaleBaseline.ts", import.meta.url), text);
  expect(lines.length).toBeGreaterThan(0);
});
