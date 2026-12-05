import type { FixtureReply } from "../scenario";

export const secondaryBarsReply = (page: { bars: unknown[]; current: unknown }): FixtureReply => ({ body: { ...page, source: "kis" } });

export const FORBIDDEN_WORDS = /키움|한투|점검|장애/;
