import { type ComponentType, useEffect, useState } from "react";
import { loadScreenPart } from "./screenPart";

type Received<P> = { readonly Body: ComponentType<P> } | { readonly error: unknown };

export interface ReceivedPart<P> {
  readonly Part: ComponentType<P>;
  readonly preload: () => void;
}

export function receivedPart<P extends object>(load: () => Promise<ComponentType<P>>): ReceivedPart<P> {
  let pending: Promise<Received<P>> | null = null;
  let received: Received<P> | null = null;
  const loadOnce = () =>
    (pending ??= load().then((Body) => (received = { Body })).catch((error: unknown) => {
      pending = null;
      throw error;
    }));
  function Part(props: P) {
    const [loaded, setLoaded] = useState(received);
    useEffect(() => {
      if (loaded !== null) return;
      let mounted = true;
      const show = (next: Received<P>) => {
        if (mounted) setLoaded(next);
      };
      loadScreenPart(loadOnce).then(show, (error: unknown) => show({ error }));
      return () => {
        mounted = false;
      };
    }, [loaded]);
    if (loaded === null) return null;
    if ("error" in loaded) throw loaded.error;
    return <loaded.Body {...props} />;
  }
  return { Part, preload: () => void loadOnce().catch(() => {}) };
}
