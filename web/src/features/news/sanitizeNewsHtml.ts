export type SafeNewsNode =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "br" }
  | { readonly kind: "hr" }
  | {
      readonly kind: "p" | "strong" | "em" | "ul" | "ol" | "li" | "table" | "thead" | "tbody" | "tfoot" | "tr";
      readonly children: readonly SafeNewsNode[];
    }
  | {
      readonly kind: "th" | "td";
      readonly children: readonly SafeNewsNode[];
      readonly colSpan?: number;
      readonly rowSpan?: number;
    };

const DISCARDED_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "object",
  "embed",
  "img",
  "picture",
  "source",
  "svg",
  "canvas",
  "video",
  "audio",
  "form",
  "input",
  "textarea",
  "select",
  "button",
  "head",
  "meta",
  "link",
  "template",
  "map",
  "area",
  "base",
]);

const TABLE_STRUCTURE_TAGS: ReadonlySet<string> = new Set(["table", "thead", "tbody", "tfoot", "tr"]);
const HEADING_TAGS: ReadonlySet<string> = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const PARAGRAPH_TAGS: ReadonlySet<string> = new Set(["p", "div", "section", "article", "blockquote"]);
const STRONG_TAGS: ReadonlySet<string> = new Set(["strong", "b"]);
const EM_TAGS: ReadonlySet<string> = new Set(["em", "i"]);
const CONTAINER_TAGS: ReadonlySet<string> = new Set(["ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr"]);
const MAX_CELL_SPAN = 20;

function parseSpan(element: Element, attr: string): number | undefined {
  const raw = element.getAttribute(attr);
  if (raw === null || !/^\d+$/.test(raw.trim())) return undefined;
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 1) return undefined;
  const clamped = Math.min(value, MAX_CELL_SPAN);
  return clamped > 1 ? clamped : undefined;
}

function hasVisibleContent(nodes: readonly SafeNewsNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === "text") {
      if (node.text.trim().length > 0) return true;
    } else if (node.kind === "br" || node.kind === "hr" || node.kind === "th" || node.kind === "td") {
      return true;
    } else if (hasVisibleContent(node.children)) {
      return true;
    }
  }
  return false;
}

function isWhitespaceText(node: SafeNewsNode): boolean {
  return node.kind === "text" && node.text.trim().length === 0;
}

function compactNodes(rawNodes: readonly SafeNewsNode[], trimEdges: boolean): SafeNewsNode[] {
  const merged: SafeNewsNode[] = [];
  for (const node of rawNodes) {
    if (node.kind === "text") {
      const normalized = node.text.replace(/[\t\n\f\r ]+/g, " ");
      if (normalized.length === 0) continue;
      const prev = merged.at(-1);
      if (prev && prev.kind === "text") {
        merged[merged.length - 1] = { kind: "text", text: (prev.text + normalized).replace(/[\t\n\f\r ]+/g, " ") };
      } else {
        merged.push({ kind: "text", text: normalized });
      }
    } else {
      merged.push(node);
    }
  }
  if (!trimEdges) return merged;
  let start = 0;
  let end = merged.length;
  while (start < end && isWhitespaceText(merged[start]!)) start += 1;
  while (end > start && isWhitespaceText(merged[end - 1]!)) end -= 1;
  const sliced = merged.slice(start, end);
  if (sliced.length > 0 && sliced[0]!.kind === "text") {
    const trimmed = sliced[0]!.text.trimStart();
    sliced[0] = { kind: "text", text: trimmed };
  }
  const lastIndex = sliced.length - 1;
  if (lastIndex >= 0 && sliced[lastIndex]!.kind === "text") {
    const trimmed = sliced[lastIndex]!.text.trimEnd();
    sliced[lastIndex] = { kind: "text", text: trimmed };
  }
  return sliced.filter((node) => !(node.kind === "text" && node.text.length === 0));
}

function isContainerKind(
  tag: string,
): tag is "ul" | "ol" | "li" | "table" | "thead" | "tbody" | "tfoot" | "tr" {
  return CONTAINER_TAGS.has(tag);
}

function sanitizeNode(node: Node): SafeNewsNode[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? "";
    return text.length > 0 ? [{ kind: "text", text }] : [];
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  const element = node as Element;
  const tag = element.tagName.toLowerCase();
  if (DISCARDED_TAGS.has(tag)) return [];
  if (tag === "br") return [{ kind: "br" }];
  if (tag === "hr") return [{ kind: "hr" }];

  const rawChildren: SafeNewsNode[] = [];
  for (const child of Array.from(element.childNodes)) {
    rawChildren.push(...sanitizeNode(child));
  }

  if (HEADING_TAGS.has(tag)) {
    const children = compactNodes(rawChildren, true);
    if (!hasVisibleContent(children)) return [];
    return [{ kind: "p", children: [{ kind: "strong", children }] }];
  }
  if (PARAGRAPH_TAGS.has(tag)) {
    const children = compactNodes(rawChildren, true);
    return hasVisibleContent(children) ? [{ kind: "p", children }] : [];
  }
  if (STRONG_TAGS.has(tag)) {
    const children = compactNodes(rawChildren, false);
    return hasVisibleContent(children) ? [{ kind: "strong", children }] : [];
  }
  if (EM_TAGS.has(tag)) {
    const children = compactNodes(rawChildren, false);
    return hasVisibleContent(children) ? [{ kind: "em", children }] : [];
  }
  if (tag === "th" || tag === "td") {
    const children = compactNodes(rawChildren, true);
    const colSpan = parseSpan(element, "colspan");
    const rowSpan = parseSpan(element, "rowspan");
    return [
      {
        kind: tag,
        children,
        ...(colSpan !== undefined ? { colSpan } : {}),
        ...(rowSpan !== undefined ? { rowSpan } : {}),
      },
    ];
  }
  if (isContainerKind(tag)) {
    const compacted = compactNodes(rawChildren, true);
    const children = TABLE_STRUCTURE_TAGS.has(tag)
      ? compacted.filter((node) => node.kind !== "text" || node.text.trim().length > 0)
      : compacted;
    if (!hasVisibleContent(children)) return [];
    return [{ kind: tag, children }];
  }
  return rawChildren;
}

const WIRE_LINE_BREAK = String.fromCharCode(7);
const EDGE_BREAKS = /^(?:\s|<br\s*\/?>)+|(?:\s|<br\s*\/?>)+$/gi;

function wireBreaksToParagraphs(html: string): string {
  if (!html.includes(WIRE_LINE_BREAK)) return html;
  return html
    .split(WIRE_LINE_BREAK)
    .map((part) => part.replace(EDGE_BREAKS, ""))
    .filter((part) => part.length > 0)
    .join("<br><br>");
}

export function sanitizeNewsHtml(html: string): SafeNewsNode[] {
  if (html.trim().length === 0) return [];
  const doc = new DOMParser().parseFromString(wireBreaksToParagraphs(html), "text/html");
  const rawNodes: SafeNewsNode[] = [];
  for (const child of Array.from(doc.body.childNodes)) {
    rawNodes.push(...sanitizeNode(child));
  }
  return compactNodes(rawNodes, true);
}
