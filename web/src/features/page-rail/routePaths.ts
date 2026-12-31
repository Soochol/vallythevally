import { LOGIN_PATH } from "../../lib/loginLink";
import { ALL_PAGES, BOARD_DETAIL_PATH, FORMER_HOME_PATH, JOURNAL_ANALYTICS_PATH, JOURNAL_REVIEW_PATH, REQUESTS_DETAIL_PATH } from "./pages";

export const COLLECTOR_PATH = "/collector";
export const UNKNOWN_PATH = "*";

export const STAGE_PATHS: readonly string[] = [...ALL_PAGES.map(({ path }) => path), JOURNAL_REVIEW_PATH, JOURNAL_ANALYTICS_PATH, BOARD_DETAIL_PATH, REQUESTS_DETAIL_PATH];
export const SOLO_PATHS = [LOGIN_PATH, COLLECTOR_PATH, FORMER_HOME_PATH, UNKNOWN_PATH] as const;
export type SoloPath = (typeof SOLO_PATHS)[number];
export const ROUTE_PATHS: readonly string[] = [...STAGE_PATHS, ...SOLO_PATHS];
