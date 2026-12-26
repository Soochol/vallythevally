import { type ReactNode, useContext, useMemo, useRef } from "react";
import { UNSAFE_NavigationContext } from "react-router";

export function NavigationGate({ blocked, children }: { readonly blocked: boolean; readonly children: ReactNode }) {
  const outer = useContext(UNSAFE_NavigationContext);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const gated = useMemo(() => {
    const { navigator } = outer;
    return {
      ...outer,
      navigator: {
        ...navigator,
        go: (delta: number) => {
          if (!blockedRef.current) navigator.go(delta);
        },
        push: (...args: Parameters<typeof navigator.push>) => {
          if (!blockedRef.current) navigator.push(...args);
        },
        replace: (...args: Parameters<typeof navigator.replace>) => {
          if (!blockedRef.current) navigator.replace(...args);
        },
      },
    };
  }, [outer]);
  return <UNSAFE_NavigationContext.Provider value={gated}>{children}</UNSAFE_NavigationContext.Provider>;
}
