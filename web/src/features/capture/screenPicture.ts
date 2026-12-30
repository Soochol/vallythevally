import { concealFillMarks } from "../../chart/fillMarks";
import { type Box, overlaps } from "./box";

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const MAX_PIXEL_RATIO = 2;
const FRAMES = ".window-frame, .dock-group";
const LEFT_OUT = ".comm-chat-window, [popover], script, .overlay-scrollbar, .edge-light, .edge-bars, .corner-bars, .edge-join, .window-resize";
const PRIVATE_PARTS = "[data-private], [data-fill-marks]";
const STILL = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";

export interface ScreenPicture {
  readonly masked: HTMLCanvasElement;
  readonly open: HTMLCanvasElement | null;
  readonly pixelRatio: number;
}

const dataUrls = new Map<string, Promise<string | null>>();

const readAsDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

function dataUrlOf(url: string): Promise<string | null> {
  if (url.startsWith("data:")) return Promise.resolve(url);
  const known = dataUrls.get(url);
  if (known !== undefined) return known;
  const loading = fetch(url)
    .then((response) => (response.ok ? response.blob().then(readAsDataUrl) : null))
    .catch(() => null);
  dataUrls.set(url, loading);
  void loading.then((result) => {
    if (result === null) dataUrls.delete(url);
  });
  return loading;
}

function loadedFontKeys(): ReadonlySet<string> {
  const keys = new Set<string>();
  document.fonts.forEach((face) => {
    if (face.status === "loaded") keys.add(face.unicodeRange.replace(/\s/g, "").toLowerCase());
  });
  return keys;
}

async function fontRule(rule: CSSFontFaceRule, sheetUrl: string, loaded: ReadonlySet<string>): Promise<string> {
  const range = rule.style.getPropertyValue("unicode-range");
  if (!loaded.has(range.replace(/\s/g, "").toLowerCase())) return "";
  const path = /url\("?([^")]+)"?\)/.exec(rule.style.getPropertyValue("src"))?.[1];
  if (path === undefined) return "";
  const source = await dataUrlOf(new URL(path, sheetUrl).href);
  if (source === null) return "";
  const family = rule.style.getPropertyValue("font-family");
  const weight = rule.style.getPropertyValue("font-weight") || "normal";
  return `@font-face{font-family:${family};font-weight:${weight};unicode-range:${range};src:url("${source}")}`;
}

async function ruleText(rule: CSSRule, sheetUrl: string, loaded: ReadonlySet<string>): Promise<string> {
  const inner = async (rules: CSSRuleList): Promise<string> => (await Promise.all([...rules].map((item) => ruleText(item, sheetUrl, loaded)))).join("\n");
  if (rule instanceof CSSFontFaceRule) return fontRule(rule, sheetUrl, loaded);
  if (rule instanceof CSSMediaRule) return window.matchMedia(rule.conditionText).matches ? inner(rule.cssRules) : "";
  if (rule instanceof CSSLayerBlockRule) return `@layer ${rule.name}{${await inner(rule.cssRules)}}`;
  if (rule instanceof CSSSupportsRule) return `@supports ${rule.conditionText}{${await inner(rule.cssRules)}}`;
  return rule.cssText;
}

async function pageStyles(): Promise<string> {
  const loaded = loadedFontKeys();
  const parts = [...document.styleSheets, ...document.adoptedStyleSheets].flatMap((sheet) =>
    [...sheet.cssRules].map((rule) => ruleText(rule, sheet.href ?? document.baseURI, loaded)),
  );
  return [...(await Promise.all(parts)), STILL].join("\n");
}

function copyAttributes(from: Element, to: Element): void {
  for (const { name, value } of from.attributes) to.setAttribute(name, value);
}

function pictureOfCanvas(source: HTMLCanvasElement, copy: Element): void {
  const image = document.createElement("img");
  copyAttributes(source, image);
  image.removeAttribute("width");
  image.removeAttribute("height");
  const style = getComputedStyle(source);
  image.style.width = style.width;
  image.style.height = style.height;
  image.style.display = style.display;
  if (source.width > 0 && source.height > 0) image.src = source.toDataURL();
  copy.replaceWith(image);
}

function coverPart(source: HTMLElement, copy: HTMLElement): void {
  const box = source.getBoundingClientRect();
  const style = getComputedStyle(source);
  copy.replaceChildren();
  copy.removeAttribute("title");
  copy.removeAttribute("aria-label");
  copy.removeAttribute("value");
  if (source.dataset.private === "omit") {
    copy.style.visibility = "hidden";
    return;
  }
  const cover = document.createElement("span");
  if (style.position !== "static") cover.style.position = style.position;
  cover.style.cssText += `;display:${style.display === "inline" ? "inline-block" : style.display};flex:none;box-sizing:border-box;width:${box.width}px;height:${box.height}px;margin:${style.margin};border-radius:5px;background:var(--text-3);opacity:0.35;vertical-align:middle`;
  copy.replaceWith(cover);
}

function shiftScrolled(source: Element, copy: Element): void {
  if (source.scrollTop === 0 && source.scrollLeft === 0) return;
  for (const [index, child] of [...source.children].entries()) {
    const childCopy = copy.children[index];
    if (!(childCopy instanceof HTMLElement || childCopy instanceof SVGElement)) continue;
    if (getComputedStyle(child).position === "sticky") {
      childCopy.style.position = "relative";
      childCopy.style.zIndex = "1";
      const settled = child.getBoundingClientRect().top - source.getBoundingClientRect().top - source.clientTop;
      const natural = (child as HTMLElement).offsetTop - (source as HTMLElement).offsetTop;
      if (natural > settled) childCopy.style.translate = `0 ${-source.scrollTop}px`;
    } else {
      childCopy.style.translate = `${-source.scrollLeft}px ${-source.scrollTop}px`;
    }
  }
}

async function copyPage(root: HTMLElement, region: Box, only: Element | null, hidePrivate: boolean): Promise<Node> {
  const copy = root.cloneNode(true) as HTMLElement;
  const sources = [root, ...root.querySelectorAll("*")];
  const copies = [copy, ...copy.querySelectorAll("*")];
  const waiting: Promise<void>[] = [];
  const removed: Element[] = [];
  const covered: [HTMLElement, HTMLElement][] = [];
  const canvases: [HTMLCanvasElement, Element][] = [];
  for (const [index, source] of sources.entries()) {
    const target = copies[index]!;
    if (source.matches(LEFT_OUT)) {
      removed.push(target);
      continue;
    }
    if (source.matches(FRAMES) && ((only !== null && source !== only) || !overlaps(source.getBoundingClientRect(), region))) {
      removed.push(target);
      continue;
    }
    shiftScrolled(source, target);
    if (source instanceof HTMLCanvasElement) canvases.push([source, target]);
    else if (source instanceof HTMLImageElement) {
      const address = source.currentSrc || source.src;
      target.removeAttribute("srcset");
      target.removeAttribute("loading");
      waiting.push(
        dataUrlOf(address).then((url) => {
          if (url === null) target.removeAttribute("src");
          else target.setAttribute("src", url);
        }),
      );
    } else if (source instanceof HTMLInputElement) {
      target.setAttribute("value", source.value);
      target.toggleAttribute("checked", source.checked);
    } else if (source instanceof HTMLTextAreaElement) target.textContent = source.value;
    if (hidePrivate && source instanceof HTMLElement && source.dataset.private !== undefined) covered.push([source, target as HTMLElement]);
  }
  await Promise.all(waiting);
  for (const [source, target] of canvases) pictureOfCanvas(source, target);
  for (const [source, target] of covered) coverPart(source, target);
  for (const target of removed) target.remove();
  return copy;
}

async function paint(root: HTMLElement, styles: string, region: Box, only: Element | null, hidePrivate: boolean, pixelRatio: number): Promise<HTMLCanvasElement> {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const svg = document.createElementNS(SVG_NS, "svg");
  copyAttributes(document.documentElement, svg);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const holder = document.createElementNS(SVG_NS, "foreignObject");
  holder.setAttribute("width", String(width));
  holder.setAttribute("height", String(height));
  const sheet = document.createElementNS(SVG_NS, "style");
  sheet.textContent = styles;
  const html = document.createElementNS(XHTML_NS, "html");
  copyAttributes(document.documentElement, html);
  const body = document.createElementNS(XHTML_NS, "body");
  copyAttributes(document.body, body);
  body.append(await copyPage(root, region, only, hidePrivate));
  html.append(body);
  holder.append(html);
  svg.append(sheet, holder);

  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(region.width * pixelRatio);
  canvas.height = Math.round(region.height * pixelRatio);
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("canvas");
  context.fillStyle = getComputedStyle(document.body).backgroundColor;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, -region.x * pixelRatio, -region.y * pixelRatio, width * pixelRatio, height * pixelRatio);
  return canvas;
}

const nextFrames = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

export function showsPrivateParts(region: Box, only: Element | null = null): boolean {
  return [...(only ?? document).querySelectorAll(PRIVATE_PARTS)].some((part) => {
    const box = part.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && overlaps(box, region);
  });
}

export async function takeScreenPicture(region: Box, only: Element | null = null): Promise<ScreenPicture> {
  const root = document.getElementById("root");
  if (root === null) throw new Error("root");
  const pixelRatio = Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio);
  const styles = await pageStyles();
  if (!showsPrivateParts(region, only)) {
    return { masked: await paint(root, styles, region, only, true, pixelRatio), open: null, pixelRatio };
  }
  const open = await paint(root, styles, region, only, false, pixelRatio);
  concealFillMarks(true);
  try {
    await nextFrames();
    return { masked: await paint(root, styles, region, only, true, pixelRatio), open, pixelRatio };
  } finally {
    concealFillMarks(false);
  }
}
