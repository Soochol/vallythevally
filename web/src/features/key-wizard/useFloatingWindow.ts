import { useCallback, useEffect, useRef, useState } from "react";
import { isDesktopApp } from "../../shell";

interface FloatingWindowSize {
  readonly width: number;
  readonly height: number;
}

interface FloatingWindowHost {
  requestWindow(size: FloatingWindowSize): Promise<Window>;
}

declare global {
  interface Window {
    readonly documentPictureInPicture?: FloatingWindowHost;
  }
}

const floatingWindowHost = (): FloatingWindowHost | null => (isDesktopApp() ? null : (window.documentPictureInPicture ?? null));

function copyAppearance(target: Document) {
  for (const { name, value } of document.documentElement.attributes) target.documentElement.setAttribute(name, value);
  const style = target.createElement("style");
  style.textContent = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).map((rule) => rule.cssText).join("\n");
  target.head.append(style);
}

export interface FloatingWindow {
  readonly available: boolean;
  readonly body: HTMLElement | null;
  open(): void;
  returnToOpener(): void;
}

export function useFloatingWindow(title: string, { width, height }: FloatingWindowSize): FloatingWindow {
  const [available, setAvailable] = useState(() => floatingWindowHost() !== null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const held = useRef<Window | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      held.current?.close();
      held.current = null;
    };
  }, []);

  const open = useCallback(() => {
    const host = floatingWindowHost();
    if (host === null || held.current !== null) return;
    void host.requestWindow({ width, height }).then(
      (opened) => {
        if (!mounted.current) {
          opened.close();
          return;
        }
        copyAppearance(opened.document);
        opened.document.title = title;
        held.current = opened;
        opened.addEventListener("pagehide", () => {
          if (held.current !== opened) return;
          held.current = null;
          setBody(null);
        });
        setBody(opened.document.body);
      },
      () => {
        if (mounted.current) setAvailable(false);
      },
    );
  }, [height, title, width]);

  const returnToOpener = useCallback(() => {
    window.focus();
    held.current?.close();
  }, []);

  return { available, body, open, returnToOpener };
}
