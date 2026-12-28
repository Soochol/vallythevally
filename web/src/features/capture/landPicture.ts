import type { Box } from "./box";

const FLIGHT_MS = 440;
const CHAT_WINDOW = ".comm-chat-window";

export function tuckChat(inside: Element | null, tucked: boolean): void {
  inside?.closest(CHAT_WINDOW)?.toggleAttribute("data-tucked", tucked);
}

export function landPicture(thumb: HTMLCanvasElement, from: Box | null): (() => void) | undefined {
  const chat = thumb.closest<HTMLElement>(CHAT_WINDOW);
  if (chat === null || !chat.hasAttribute("data-tucked")) return;
  chat.style.transition = "none";
  chat.removeAttribute("data-tucked");
  const to = thumb.getBoundingClientRect();
  chat.setAttribute("data-tucked", "");
  chat.getBoundingClientRect();
  chat.style.transition = "";
  chat.removeAttribute("data-tucked");
  if (from === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const flying = document.createElement("canvas");
  flying.width = thumb.width;
  flying.height = thumb.height;
  flying.getContext("2d")?.drawImage(thumb, 0, 0);
  flying.className = "cap-flying";
  flying.style.cssText = `left:${from.x}px;top:${from.y}px;width:${from.width}px;height:${from.height}px`;
  document.body.append(flying);
  thumb.style.opacity = "0";
  const settle = () => {
    flying.remove();
    thumb.style.opacity = "";
  };
  const flight = flying.animate(
    [{ transform: "none" }, { transform: `translate(${to.x - from.x}px, ${to.y - from.y}px) scale(${to.width / from.width}, ${to.height / from.height})` }],
    { duration: FLIGHT_MS, easing: "cubic-bezier(0.35, 0.9, 0.3, 1)", fill: "forwards" },
  );
  flight.onfinish = settle;
  return () => {
    flight.cancel();
    settle();
  };
}
