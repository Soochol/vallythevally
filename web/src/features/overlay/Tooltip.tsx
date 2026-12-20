import { useEffect, useId, useState } from "react";
import { Kbd } from "../ui/Kbd";
import { Popover } from "../../ui/Popover";

const SHOW_DELAY_MS = 400;

interface SuppressedElement {
  read: () => string | null;
  restore: () => void;
}

interface SuppressedChain {
  target: HTMLElement;
  restore: () => void;
}

const withoutSpaces = (text: string) => text.replace(/\s+/g, "");
const clips = (overflow: string) => overflow === "hidden" || overflow === "clip";

function isCut(element: HTMLElement): boolean {
  if (element.clientWidth <= 1) return false;
  const style = getComputedStyle(element);
  return (clips(style.overflowX) && element.scrollWidth > element.clientWidth)
    || (clips(style.overflowY) && element.scrollHeight > element.clientHeight + 1);
}

function showsWholeText(target: HTMLElement, text: string): boolean {
  if (withoutSpaces(target.innerText) !== withoutSpaces(text)) return false;
  const holder = getComputedStyle(target).display === "inline" ? target.parentElement : null;
  return ![target, ...(holder ? [holder] : []), ...target.querySelectorAll<HTMLElement>("*")].some(isCut);
}

const dropTitle = (target: HTMLElement) => Element.prototype.removeAttribute.call(target, "title");

function suppressElementTitle(target: HTMLElement, onChange?: (text: string | null) => void): SuppressedElement {
  let text: string | null = target.getAttribute("title");
  let mirrored: string | null = null;
  const ownsDescription = () => target.getAttribute("aria-description") === mirrored;
  const describe = (nextText: string | null) => {
    if (!ownsDescription()) return;
    mirrored = nextText && nextText !== target.innerText ? nextText : null;
    if (mirrored) target.setAttribute("aria-description", mirrored); else target.removeAttribute("aria-description");
  };
  const follow = (nextText: string | null) => {
    text = nextText;
    describe(nextText);
    onChange?.(nextText);
  };
  const takeTitle = () => {
    const current = target.getAttribute("title");
    dropTitle(target);
    follow(current);
  };
  const watcher = new MutationObserver(() => { if (target.hasAttribute("title")) takeTitle(); });
  target.removeAttribute = (name: string) => {
    if (name.toLowerCase() === "title") follow(null);
    Element.prototype.removeAttribute.call(target, name);
  };
  takeTitle();
  watcher.observe(target, { attributes: true, attributeFilter: ["title"] });
  return {
    read: () => text,
    restore: () => {
      watcher.disconnect();
      Reflect.deleteProperty(target, "removeAttribute");
      if (mirrored !== null && ownsDescription()) target.removeAttribute("aria-description");
      if (text !== null && !target.hasAttribute("title")) target.title = text;
    },
  };
}

export function TooltipHost() {
  const [tip, setTip] = useState<{ target: HTMLElement; text: string } | null>(null);
  const id = useId();
  useEffect(() => {
    let suppressed: SuppressedChain | null = null;
    const suppressedTitles = new Map<HTMLElement, () => string | null>();

    let timer: ReturnType<typeof setTimeout> | undefined;
    let focused: HTMLElement | null = null;
    let focusFromPointer = false;

    const titleOf = (el: HTMLElement): string | null => suppressedTitles.get(el)?.() ?? el.getAttribute("title");

    const findTitledAncestor = (start: Element): HTMLElement | null => {
      for (let cur: Element | null = start; cur; cur = cur.parentElement) {
        if (cur instanceof HTMLElement && cur.tagName !== "IFRAME" && titleOf(cur) !== null) {
          return cur;
        }
      }
      return null;
    };

    const hide = () => {
      clearTimeout(timer);
      setTip(null);
    };

    const showAfter = (target: HTMLElement, delay: number) => {
      hide();
      const reveal = () => {
        const text = titleOf(target);
        if (!text || showsWholeText(target, text)) return;
        setTip({ target, text });
      };
      if (delay === 0) reveal(); else timer = setTimeout(reveal, delay);
    };

    const onTitleChange = (el: HTMLElement, nextText: string | null) => {
      if (el !== focused) return;
      setTip((shown) => shown && (nextText && !showsWholeText(el, nextText) ? { target: el, text: nextText } : null));
    };

    const releaseSuppressed = () => {
      suppressed?.restore();
      suppressed = null;
    };

    const suppressNativeTip = (target: HTMLElement): SuppressedChain => {
      const entries: { el: HTMLElement; entry: SuppressedElement }[] = [];
      const suppress = (el: HTMLElement) => {
        const entry = suppressElementTitle(el, (nextText) => onTitleChange(el, nextText));
        suppressedTitles.set(el, entry.read);
        entries.push({ el, entry });
      };
      suppress(target);
      for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.hasAttribute("title")) suppress(ancestor);
      }
      return {
        target,
        restore: () => {
          for (const { el, entry } of entries) {
            suppressedTitles.delete(el);
            entry.restore();
          }
        },
      };
    };

    const onPointerOver = (e: Event) => {
      if (!(e.target instanceof Element)) return;
      const next = findTitledAncestor(e.target);
      const nextTitle = next ? titleOf(next) : null;
      if (suppressed) {
        if (next === suppressed.target || (next && suppressed.target.contains(next) && !nextTitle)) return;
        releaseSuppressed();
      }
      if (!next || !nextTitle) return;
      suppressed = suppressNativeTip(next);
    };

    const onPointerOut = (e: Event) => {
      if (e instanceof PointerEvent && e.relatedTarget instanceof Node && suppressed?.target.contains(e.relatedTarget)) return;
      releaseSuppressed();
    };

    const onPointerDown = () => {
      focusFromPointer = true;
      hide();
    };

    const onPointerUp = () => {
      focusFromPointer = false;
    };

    const onKeyDown = () => {
      focusFromPointer = false;
      hide();
    };

    const onFocusIn = (e: Event) => {
      const fromPointer = focusFromPointer;
      focusFromPointer = false;
      focused = null;
      hide();
      if (fromPointer || !(e.target instanceof Element)) return;
      const next = findTitledAncestor(e.target);
      if (!next || next.hasAttribute("data-own-tooltip")) return;
      const text = titleOf(next);
      if (!text) return;
      focused = next;
      showAfter(next, next.matches(":focus-visible") ? 0 : SHOW_DELAY_MS);
    };

    const onFocusOut = () => {
      focused = null;
      hide();
    };

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerUp, true);
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("mouseup", onPointerUp, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      hide();
      releaseSuppressed();
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("mouseup", onPointerUp, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);
  useEffect(() => {
    if (!tip) return;
    const previous = tip.target.getAttribute("aria-describedby");
    tip.target.setAttribute("aria-describedby", [previous, id].filter(Boolean).join(" "));
    return () => { if (previous) tip.target.setAttribute("aria-describedby", previous); else tip.target.removeAttribute("aria-describedby"); };
  }, [id, tip]);
  return tip && <Popover key={tip.text} anchorRect={() => tip.target.getBoundingClientRect()} role="tooltip" id={id} focus={false} dismiss={false} restoreFocus={false} onClose={() => setTip(null)} className="ui-tooltip"><TipText text={tip.text} /></Popover>;
}

const KEYS_IN_TITLE = /^(.*?) \(([^()]+)\)(.*)$/;

function TipText({ text }: { text: string }) {
  const [, name, keys, rest] = KEYS_IN_TITLE.exec(text) ?? [];
  if (name === undefined || keys === undefined) return text;
  return <span className="inline-flex items-center gap-1.5">{name}<Kbd variant="box">{keys}</Kbd>{rest}</span>;
}
