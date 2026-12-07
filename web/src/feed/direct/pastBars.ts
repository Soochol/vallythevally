import type { BarsPage } from "../../api/generated/BarsPage";
import { fetchBarsPage, type BarsQuery } from "../../api/bars";
import type { FetchSeed } from "../legacy";

export type PastBars = (q: BarsQuery, signal?: AbortSignal) => Promise<BarsPage>;

export const serverPastBars: PastBars = fetchBarsPage;

export const pastSeed = (past: PastBars): FetchSeed => async (key, signal) => (await past({ ...key, limit: 1 }, signal)).current;
