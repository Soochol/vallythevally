import { createContext, type ReactNode, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { usePhoneLive } from "./usePhoneVisibility";

export interface PhoneViewItem {
  readonly id: string;
  readonly label: string;
}

export interface PhoneViews {
  readonly label: string;
  readonly items: readonly PhoneViewItem[];
  readonly activeId: string;
  readonly onSelect: (id: string) => void;
}

type RegisterPhoneViews = (owner: string, views: PhoneViews | null) => void;

const PhoneViewsContext = createContext<RegisterPhoneViews | null>(null);

export function usePhoneViewRegistry(): {
  readonly registered: PhoneViews | null;
  readonly register: RegisterPhoneViews;
} {
  const [entries, setEntries] = useState<ReadonlyMap<string, PhoneViews>>(() => new Map());
  const register = useCallback<RegisterPhoneViews>((owner, views) => {
    setEntries((previous) => {
      if (views === null && !previous.has(owner)) return previous;
      const next = new Map(previous);
      if (views === null) next.delete(owner);
      else next.set(owner, views);
      return next;
    });
  }, []);
  return { registered: entries.values().next().value ?? null, register };
}

export function PhoneViewsProvider({
  register,
  children,
}: {
  readonly register: RegisterPhoneViews;
  readonly children: ReactNode;
}) {
  return <PhoneViewsContext.Provider value={register}>{children}</PhoneViewsContext.Provider>;
}

export function usePhoneViews(views: PhoneViews | null): void {
  const register = useContext(PhoneViewsContext);
  const { active } = usePhoneLive();
  const owner = useId();
  const latest = useRef(views);
  useLayoutEffect(() => {
    latest.current = views;
  });
  const key = views === null ? null : JSON.stringify([views.label, views.activeId, views.items]);
  useLayoutEffect(() => {
    const current = latest.current;
    if (register === null || !active || key === null || current === null) return;
    register(owner, {
      label: current.label,
      items: current.items,
      activeId: current.activeId,
      onSelect: (id) => latest.current?.onSelect(id),
    });
    return () => register(owner, null);
  }, [register, active, key, owner]);
}
