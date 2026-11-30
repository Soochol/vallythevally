import { useInRouterContext, useNavigate } from "react-router";
import { sendJson } from "../../api/http";
import { readDraft, writeDraft } from "./draft";
import type { BacktestFromScreen } from "../../api/generated/BacktestFromScreen";
import type { Screen } from "../../api/generated/Screen";

const INCOMING_KEY = "vally.backtest.incoming";

export interface Incoming {
  source: string;
  unsupported: string[];
  name: string;
}

export async function openScreenInBacktest(screen: Screen, navigate: (to: string) => void): Promise<void> {
  const converted = await sendJson<BacktestFromScreen>("POST", "/api/backtest/from-screen", JSON.stringify(screen));
  const incoming: Incoming = { source: converted.source, unsupported: converted.unsupported, name: screen.name };
  try {
    sessionStorage.setItem(INCOMING_KEY, JSON.stringify(incoming));
  } catch {
    return;
  }
  navigate("/backtest");
}

export interface Claim {
  incoming: Incoming;
  previous: string;
}

let claimed: Claim | null = null;

function readIncoming(): Incoming | null {
  try {
    const raw = sessionStorage.getItem(INCOMING_KEY);
    if (raw === null) return null;
    sessionStorage.removeItem(INCOMING_KEY);
    const parsed = JSON.parse(raw) as Partial<Incoming>;
    return typeof parsed.source === "string" ? { source: parsed.source, unsupported: Array.isArray(parsed.unsupported) ? parsed.unsupported : [], name: parsed.name ?? "" } : null;
  } catch {
    return null;
  }
}

export function claimIncoming(): Claim | null {
  const incoming = readIncoming();
  if (incoming) {
    claimed = { incoming, previous: readDraft() };
    writeDraft(incoming.source);
  }
  return claimed;
}

function useRoutedNavigate(): (to: string) => void {
  return useNavigate();
}

const unrouted = (): null => null;

export function useBacktestOpener(): ((screen: Screen) => void) | null {
  const useOpener = useInRouterContext() ? useRoutedNavigate : unrouted;
  const navigate = useOpener();
  return navigate ? (screen: Screen) => void openScreenInBacktest(screen, navigate).catch(() => undefined) : null;
}
