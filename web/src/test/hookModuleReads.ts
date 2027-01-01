const BEFORE_ALL_CALL = /^([ \t]*)beforeAll\((?:.*\);$|[\s\S]*?^\1\}.*\);$)/gm;
const MODULE_READ = /\bimport\(|\bpreload/;

export function moduleReadingHooks(sources: Readonly<Record<string, string>>): string[] {
  return Object.entries(sources).flatMap(([path, source]) =>
    [...source.matchAll(BEFORE_ALL_CALL)]
      .filter(([call]) => MODULE_READ.test(call))
      .map((call) => `${path}:${source.slice(0, call.index).split("\n").length}`));
}
