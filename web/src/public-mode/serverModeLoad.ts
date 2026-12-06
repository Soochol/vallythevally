import { getJson } from "../api/http";
import { parseServerModePayload, SERVER_MODE_PATH, useServerModeStore, type ServerModePayload } from "./serverMode";
import type { ServerModeKind } from "../api/generated/ServerModeKind";
import { kstIsoDate } from "../lib/kst";

export const SERVER_MODE_TIMEOUT_MS = 5_000;

type ReadMode = (signal: AbortSignal) => Promise<unknown>;

const readFromServer: ReadMode = (signal) => getJson<unknown>(SERVER_MODE_PATH, signal);

export async function loadServerMode(read: ReadMode = readFromServer): Promise<ServerModeKind> {
  let parsed: ServerModePayload = { kind: "local", marketClosedToday: false };
  try {
    parsed = parseServerModePayload(await read(AbortSignal.timeout(SERVER_MODE_TIMEOUT_MS)));
  } catch {
    parsed = { kind: "local", marketClosedToday: false };
  }
  const marketClosedDay = parsed.marketClosedToday ? kstIsoDate(Math.floor(Date.now() / 1000)) : null;
  useServerModeStore.setState({ ...parsed, marketClosedDay });
  return parsed.kind;
}
