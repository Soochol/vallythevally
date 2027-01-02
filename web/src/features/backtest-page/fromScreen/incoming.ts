import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { fetchBacktestFromScreen } from "../../../api/backtest";
import type { Screen } from "../../../api/generated/Screen";
import { failureText } from "../failureText";
import { leftOutText, type StrategyDoc } from "./origin";

export const useIncomingStrategy = create<{ strategy: StrategyDoc | null }>()(() => ({ strategy: null }));

export function takeIncomingStrategy(): StrategyDoc | null {
  const { strategy } = useIncomingStrategy.getState();
  if (strategy) useIncomingStrategy.setState({ strategy: null });
  return strategy;
}

export interface Refusal {
  screenId: string;
  reasons: string[];
}

export function useOpenInBacktest(onOpened: () => void) {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const open = async (screen: Screen, { followsScreen = true }: { followsScreen?: boolean } = {}) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setRefusal(null);
    setPending(true);
    const refuse = (reasons: string[]) => setRefusal({ screenId: screen.id, reasons });
    try {
      const reply = await fetchBacktestFromScreen(screen, controller.signal);
      if (controller.signal.aborted) return;
      if (reply.kind === "nothing") {
        refuse(reply.leftOut.length > 0 ? reply.leftOut.map(leftOutText) : ["옮길 수 있는 조건이 없습니다"]);
        return;
      }
      const { source, fingerprint, leftOut } = reply;
      useIncomingStrategy.setState({ strategy: followsScreen ? { source, origin: { screenId: screen.id, name: screen.name, fingerprint, source, leftOut } } : { source } });
      onOpened();
    } catch (error: unknown) {
      if (!controller.signal.aborted) refuse([failureText(error, "조건식을 백테스트로 옮기지 못했습니다")]);
    } finally {
      if (request.current === controller) setPending(false);
    }
  };
  return { open, pending, refusal, dismiss: () => setRefusal(null) };
}
