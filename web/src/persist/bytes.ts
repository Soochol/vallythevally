import { MAX_WATCH_GROUPS, MAX_WATCH_MEMO } from "../lib/watchlist";

export const PAYLOAD_LIMIT_BYTES = 64 * 1024;

const encoder = new TextEncoder();

export const byteLength = (json: string) => encoder.encode(json).length;

const MAX_STORED_WATCHLISTS = 20;
const MAX_WATCHLIST_ID_BYTES = 64;
const MAX_WATCH_ICON_BYTES = 20;
const MAX_WATCH_COLOR_BYTES = 20;
const LONGEST_WATCH_GROUP_WRAPPER_BYTES = byteLength('{"id":"","name":"","icon":"","color":"","opacity":100,"effect":"sheen","iconTint":true,"symbols":[]},') + MAX_WATCHLIST_ID_BYTES + 4 * MAX_WATCH_MEMO + MAX_WATCH_ICON_BYTES + MAX_WATCH_COLOR_BYTES;
const LONGEST_WATCHLIST_WRAPPER_BYTES = LONGEST_WATCH_GROUP_WRAPPER_BYTES + byteLength('"groups":[],') + MAX_WATCH_GROUPS * LONGEST_WATCH_GROUP_WRAPPER_BYTES;
export const WATCHLISTS_LIMIT_BYTES = (MAX_WATCH_GROUPS + 1) * PAYLOAD_LIMIT_BYTES + MAX_STORED_WATCHLISTS * LONGEST_WATCHLIST_WRAPPER_BYTES;

export const exceedsLimit = (value: unknown, limit = PAYLOAD_LIMIT_BYTES) => byteLength(JSON.stringify(value)) > limit;
