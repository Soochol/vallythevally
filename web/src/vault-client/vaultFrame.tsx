import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { VaultStatus } from "../vault/protocol";
import { VaultClient } from "./client";

export const VAULT_READY_TIMEOUT_MS = 10_000;
export const VAULT_UNAVAILABLE_TEXT = "금고를 열지 못했습니다. 잠시 뒤 새로고침하거나 운영자에게 문의하세요.";

export interface VaultFrameEvents {
  onReady?(status: VaultStatus): void;
  onKeySaved?(status: VaultStatus): void;
  onKeyRemoved?(status: VaultStatus): void;
}

export function useVaultFrame(origin: string, events: VaultFrameEvents = {}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const client = useMemo(() => new VaultClient(() => frameRef.current?.contentWindow ?? null, origin), [origin]);
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const latest = useRef(events);
  latest.current = events;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => client.receive(event);
    window.addEventListener("message", onMessage);
    const readyTimer = setTimeout(() => setUnavailable(true), VAULT_READY_TIMEOUT_MS);
    const stops = [
      client.onReady((next) => {
        clearTimeout(readyTimer);
        setUnavailable(false);
        setStatus(next);
        latest.current.onReady?.(next);
      }),
      client.onUnavailable(() => setUnavailable(true)),
      client.onKeySaved((next) => {
        setStatus(next);
        latest.current.onKeySaved?.(next);
      }),
      client.onKeyRemoved((next) => {
        setStatus(next);
        latest.current.onKeyRemoved?.(next);
      }),
      client.onPrompt(setPromptOpen),
    ];
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(readyTimer);
      for (const stop of stops) stop();
    };
  }, [client]);

  return { frameRef, client, status, setStatus, failed: unavailable && status === null, promptOpen };
}

export function VaultFrame({ frameRef, src, className, tabIndex }: { frameRef: RefObject<HTMLIFrameElement | null>; src: string; className: string; tabIndex?: number }) {
  return <iframe ref={frameRef} title="증권사 키 금고" src={src} allow="clipboard-read" referrerPolicy="no-referrer" tabIndex={tabIndex} className={className} />;
}
