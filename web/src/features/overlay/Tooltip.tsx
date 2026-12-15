import { useEffect, useId, useState } from "react";
import { Kbd } from "../ui/Kbd";
import { Popover } from "../../ui/Popover";

const SHOW_DELAY_MS = 400;
const SWEEP_DELAY_MS = 80;
const SWEEP_WINDOW_MS = 600;

interface HeldTitle { target: HTMLElement; text: string | null; restore: (() => void) | null }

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

function suppressElementTitle(target: HTMLElement, onChange?: (text: string | null) => void): () => void {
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
  return () => {
    watcher.disconnect();
    Reflect.deleteProperty(target, "removeAttribute");
    if (mirrored !== null && ownsDescription()) target.removeAttribute("aria-description");
    if (text !== null && !target.hasAttribute("title")) target.title = text;
  };
}

export function TooltipHost() {
  const [tip, setTip] = useState<{ target: HTMLElement; text: string } | null>(null);
  const id = useId();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let held: HeldTitle | null = null;
    let shown = false;
    let closedAt = Number.NEGATIVE_INFINITY;
    const hide = () => {
      clearTimeout(timer);
      if (shown) closedAt = performance.now();
      shown = false;
      setTip(null);
    };
    const showAfter = (next: HeldTitle, target: HTMLElement, delay: number) => {
      const reveal = () => {
        if (!next.text || showsWholeText(target, next.text)) return;
        shown = true;
        setTip({ target, text: next.text });
      };
      if (delay === 0) reveal(); else timer = setTimeout(reveal, delay);
    };
    const release = () => {
      hide();
      held?.restore?.();
      held = null;
    };
    const suppressNativeTip = (next: HeldTitle) => {
      const { target } = next;
      const restores: (() => void)[] = [
        suppressElementTitle(target, (text) => {
          next.text = text;
          setTip((shown) => shown && (text && !showsWholeText(target, text) ? { target, text } : null));
        }),
      ];
      for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.hasAttribute("title")) restores.push(suppressElementTitle(ancestor));
      }
      next.restore = () => {
        for (const restore of restores) restore();
      };
    };
    const hold = (target: HTMLElement, byPointer: boolean) => {
      const next: HeldTitle = { target, text: target.title, restore: null };
      if (byPointer) suppressNativeTip(next);
      held = next;
      const sweeping = performance.now() - closedAt < SWEEP_WINDOW_MS;
      const byKeyboard = !byPointer && target.matches(":focus-visible");
      showAfter(next, target, byKeyboard ? 0 : sweeping ? SWEEP_DELAY_MS : SHOW_DELAY_MS);
    };
    const show = (e: Event) => {
      if (!(e.target instanceof Element)) return;
      const byPointer = e.type === "pointerover";
      const next = e.target.closest<HTMLElement>("[title]:not(iframe)");
      if (held?.target.contains(e.target) && (!next || next.contains(held.target))) {
        if (byPointer && !held.restore) suppressNativeTip(held);
        return;
      }
      if (!next?.title) return;
      release();
      hold(next, byPointer);
    };
    const leave = (e: Event) => {
      if (e instanceof PointerEvent && e.relatedTarget instanceof Node && held?.target.contains(e.relatedTarget)) return;
      release();
    };
    document.addEventListener("pointerover", show);
    document.addEventListener("focusin", show);
    document.addEventListener("pointerout", leave);
    document.addEventListener("focusout", leave);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("keydown", hide);
    return () => {
      release();
      document.removeEventListener("pointerover", show);
      document.removeEventListener("focusin", show);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("focusout", leave);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("keydown", hide);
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
