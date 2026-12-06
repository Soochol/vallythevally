import { createContext, createElement, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";

export const PHONE_VISIBILITY_GRACE_MS = 5000;

export interface VisibilityGateOptions {
  readonly graceMs?: number;
  readonly onSuspend?: () => void;
  readonly onResume?: () => void;
}

export interface VisibilityGate {
  handleVisibility(state: DocumentVisibilityState): void;
  isLive(): boolean;
  dispose(): void;
}

export function createVisibilityGate({
  graceMs = PHONE_VISIBILITY_GRACE_MS,
  onSuspend,
  onResume,
}: VisibilityGateOptions = {}): VisibilityGate {
  let live = true;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    handleVisibility: (state) => {
      if (state === "hidden") {
        if (!live || timer !== null) return;
        timer = setTimeout(() => {
          timer = null;
          live = false;
          onSuspend?.();
        }, graceMs);
        return;
      }
      clearTimer();
      if (!live) {
        live = true;
        onResume?.();
      }
    },
    isLive: () => live,
    dispose: () => {
      clearTimer();
    },
  };
}

export interface PhoneVisibilityState {
  readonly visible: boolean;
  readonly resumeCount: number;
}

export function usePhoneVisibility(options: {
  readonly graceMs?: number;
  readonly onResume?: () => void;
} = {}): PhoneVisibilityState {
  const { graceMs = PHONE_VISIBILITY_GRACE_MS, onResume } = options;
  const onResumeRef = useRef(onResume);
  onResumeRef.current = onResume;
  const [state, setState] = useState<PhoneVisibilityState>({ visible: true, resumeCount: 0 });

  useEffect(() => {
    if (typeof document === "undefined") return;
    const gate = createVisibilityGate({
      graceMs,
      onSuspend: () => setState((prev) => (prev.visible ? { ...prev, visible: false } : prev)),
      onResume: () => {
        setState((prev) => ({ visible: true, resumeCount: prev.resumeCount + 1 }));
        onResumeRef.current?.();
      },
    });
    const onVisibilityChange = () => gate.handleVisibility(document.visibilityState);
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (document.visibilityState === "hidden") gate.handleVisibility("hidden");
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      gate.dispose();
    };
  }, [graceMs]);

  return state;
}

export interface PhoneLiveValue {
  readonly active: boolean;
  readonly visible: boolean;
  readonly live: boolean;
  readonly resumeCount: number;
}

const DEFAULT_PHONE_LIVE: PhoneLiveValue = {
  active: true,
  visible: true,
  live: true,
  resumeCount: 0,
};

const PhoneLiveContext = createContext<PhoneLiveValue>(DEFAULT_PHONE_LIVE);

export function PhoneLiveProvider({
  active,
  visible,
  resumeCount,
  children,
}: {
  readonly active: boolean;
  readonly visible: boolean;
  readonly resumeCount: number;
  readonly children: ReactNode;
}) {
  const value = useMemo<PhoneLiveValue>(
    () => ({ active, visible, live: active && visible, resumeCount }),
    [active, visible, resumeCount],
  );
  return createElement(PhoneLiveContext.Provider, { value }, children);
}

export function usePhoneLive(): PhoneLiveValue {
  return useContext(PhoneLiveContext);
}

export function usePhoneSubscription(enabled: boolean, subscribe: () => () => void): void {
  const { live } = usePhoneLive();
  useEffect(() => {
    if (!live || !enabled) return;
    return subscribe();
  }, [live, enabled, subscribe]);
}
