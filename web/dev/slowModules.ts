import { setTimeout as sleep } from "node:timers/promises";
import type { Plugin } from "vite";

export function slowModules(rawDelayMs: string | undefined): Plugin | null {
  if (!rawDelayMs) return null;
  const delayMs = Number(rawDelayMs);
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error(`VALLY_UNIT_MODULE_DELAY_MS는 0 이상의 수여야 한다: ${rawDelayMs}`);
  return {
    name: "vally-slow-modules",
    enforce: "pre",
    config: () => ({ test: { fsModuleCache: false } }),
    async transform(_code, id) {
      if (id.includes("/src/") && !id.includes("/node_modules/")) await sleep(delayMs);
      return null;
    },
  };
}
