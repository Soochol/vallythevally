import { useEffect, useId, useState } from "react";
import { Kbd } from "../ui/Kbd";
import { Popover } from "../../ui/Popover";
import type { Placement } from "../../ui/position";

const SHOW_DELAY_MS = 400;
const ICON_NAME_DELAY_MS = 100;
const NEIGHBOR_WINDOW_MS = 300;

interface SuppressedElement {
  read: () => string | null;
  restore: () => void;
}

interface SuppressedChain {
  target: HTMLElement;
  restore: () => void;
}

type ActiveTip =
  | { readonly kind: "focus"; readonly target: HTMLElement }
  | { readonly kind: "hover"; readonly target: HTMLElement };

const isIconInGroup = (el: HTMLElement): boolean =>
  el.matches("button")
  && el.closest("[data-icon-tooltips], [popover]")?.hasAttribute("data-icon-tooltips") === true
  && el.innerText.trim() === "";

const opensPanelNow = (el: HTMLElement): boolean => el.getAttribute("aria-expanded") === "true";

const isHoverTooltipTarget = (el: HTMLElement): boolean =>
  !el.hasAttribute("data-own-tooltip") && (el.hasAttribute("data-hover-tooltip") || (isIconInGroup(el) && !opensPanelNow(el)));

const namesIcon = (el: HTMLElement): boolean => el.getAttribute("data-hover-tooltip") === "icon";

const placementFor = (el: HTMLElement): Placement | undefined =>
  namesIcon(el) ? "left-center"
    : isIconInGroup(el) ? el.closest("[data-icon-tooltips=right]") ? "right-center" : "bottom-center"
    : undefined;

const withoutSpaces = (text: string) => text.replace(/\s+/g, "");
const clips = (overflow: string) => overflow === "hidden" || overflow === "clip";

function isCut(element: HTMLElement): boolean {
  if (element.clientWidth <= 1) return false;
  const style = getComputedStyle(element);
  return (clips(style.overflowX) && element.scrollWidth > element.clientWidth)
    || (clips(style.overflowY) && element.scrollHeight > element.clientHeight + 1);
}

function showsWholeText(target: HTMLElement, text: string): boolean {
  if (namesIcon(target)) return false;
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
    let active: ActiveTip | null = null;
    let focusFromPointer = false;
    let iconTipLeftAt = -Infinity;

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
      timer = undefined;
      active = null;
      setTip(null);
    };

    const hideHover = () => {
      if (active?.kind !== "hover") return;
      if (timer === undefined && isIconInGroup(active.target)) iconTipLeftAt = performance.now();
      hide();
    };

    const hoverDelay = (el: HTMLElement): number => {
      if (namesIcon(el)) return ICON_NAME_DELAY_MS;
      return isIconInGroup(el) && performance.now() - iconTipLeftAt < NEIGHBOR_WINDOW_MS ? 0 : SHOW_DELAY_MS;
    };

    const showAfter = (next: ActiveTip, delay: number) => {
      hide();
      active = next;
      const reveal = () => {
        timer = undefined;
        if (active !== next) return;
        if (!next.target.isConnected || (next.kind === "hover" && !isHoverTooltipTarget(next.target))) {
          active = null;
          return;
        }
        const text = titleOf(next.target);
        if (!text || showsWholeText(next.target, text)) {
          active = null;
          return;
        }
        setTip({ target: next.target, text });
      };
      if (delay === 0) reveal(); else timer = setTimeout(reveal, delay);
    };

    const onTitleChange = (el: HTMLElement, nextText: string | null) => {
      if (active?.target !== el) return;
      if (active.kind === "hover" && !isHoverTooltipTarget(el)) {
        hide();
        return;
      }
      if (!nextText || showsWholeText(el, nextText)) {
        hide();
        return;
      }
      setTip((shown) => (shown ? { target: el, text: nextText } : null));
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
      if (suppressed && (next === suppressed.target || (next && suppressed.target.contains(next) && !nextTitle))) return;
      hideHover();
      releaseSuppressed();
      if (!next || !nextTitle) return;
      suppressed = suppressNativeTip(next);
      if (!(e instanceof PointerEvent && e.pointerType === "touch") && isHoverTooltipTarget(next) && active?.target !== next) {
        showAfter({ kind: "hover", target: next }, hoverDelay(next));
      }
    };

    const onPointerOut = (e: Event) => {
      if (e instanceof PointerEvent && e.relatedTarget instanceof Node && suppressed?.target.contains(e.relatedTarget)) return;
      hideHover();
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
      hide();
      if (fromPointer || !(e.target instanceof Element)) return;
      const next = findTitledAncestor(e.target);
      if (!next || next.hasAttribute("data-own-tooltip")) return;
      const text = titleOf(next);
      if (!text) return;
      showAfter({ kind: "focus", target: next }, next.matches(":focus-visible") ? 0 : SHOW_DELAY_MS);
    };

    const onFocusOut = () => {
      if (active?.kind === "focus") hide();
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
    if (!tip.target.isConnected) {
      setTip(null);
      return;
    }
    const previous = tip.target.getAttribute("aria-describedby");
    tip.target.setAttribute("aria-describedby", [previous, id].filter(Boolean).join(" "));
    const observer = new MutationObserver(() => {
      if (!tip.target.isConnected) setTip(null);
    });
    for (let node: Node | null = tip.target.parentNode; node; node = node.parentNode) {
      observer.observe(node, { childList: true });
    }
    return () => {
      observer.disconnect();
      if (previous) tip.target.setAttribute("aria-describedby", previous); else tip.target.removeAttribute("aria-describedby");
    };
  }, [id, tip]);
  return tip && <Popover key={tip.text} anchorRect={() => tip.target.getBoundingClientRect()} placement={placementFor(tip.target)} role="tooltip" id={id} focus={false} dismiss={false} restoreFocus={false} onClose={() => setTip(null)} className="ui-tooltip"><TipText text={tip.text} /></Popover>;
}

const KEYS_IN_TITLE = /^(.*?) \(([^()]+)\)(.*)$/;

function TipText({ text }: { text: string }) {
  const [, name, keys, rest] = KEYS_IN_TITLE.exec(text) ?? [];
  if (name === undefined || keys === undefined) return text;
  return <span className="inline-flex items-center gap-1.5">{name}<Kbd variant="box">{keys}</Kbd>{rest}</span>;
}
