import { expect, type Locator, type Page } from "@playwright/test";

export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
export const PHONE_LANDSCAPE = { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true } as const;
export const SAFE_AREA = { top: 47, right: 0, bottom: 34, left: 0 } as const;

export const PHONE_TOUCH_TARGET_SCREENS = [
  "stock",
  "stock-book",
  "home",
  "rank",
  "flow",
  "me",
  "me-menu",
  "find",
  "indicator-add",
  "watchlist",
  "watchlist-edit",
  "screener",
  "search",
  "system-settings",
] as const;

export type PhoneTouchTargetScreenId = (typeof PHONE_TOUCH_TARGET_SCREENS)[number];

export interface SafeAreaInset {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "[role='button']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='menuitemradio']",
  "[role='option']",
  "[role='switch']",
  "[role='checkbox']",
  "[role='combobox']",
].join(",");

const TOLERANCE = 0.5;

export const PHONE_TAB_LABELS = ["시장", "관심", "찾기", "순위", "내 것"] as const;

export type PhoneTabLabel = (typeof PHONE_TAB_LABELS)[number];

const PHONE_PLACE_PATHS = {
  시장: ["시장"],
  오늘: ["시장", "오늘"],
  히트맵: ["시장", "히트맵"],
  수급: ["시장", "수급"],
  업종: ["시장", "업종"],
  등락: ["시장", "등락"],
  ETF: ["시장", "ETF"],
  관심종목: ["관심"],
  "종목 찾기": ["찾기", "종목 찾기"],
  조건검색: ["찾기", "조건검색"],
  순위: ["순위"],
  거래대금: ["순위", "거래대금"],
  상승: ["순위", "상승"],
  하락: ["순위", "하락"],
  고래: ["순위", "고래"],
  프로그램: ["순위", "프로그램"],
  "내 것": ["내 것"],
  "매매 복기": ["내 것", "매매 복기"],
  백테스트: ["내 것", "백테스트"],
  채팅: ["내 것", "채팅"],
  게시판: ["내 것", "게시판"],
  요청사항: ["내 것", "요청사항"],
  운영: ["내 것", "운영"],
  설정: ["내 것", "설정"],
} as const satisfies Record<string, readonly [PhoneTabLabel, string?]>;

export type PhonePlaceName = keyof typeof PHONE_PLACE_PATHS;

export function phoneTab(page: Page, label: PhoneTabLabel): Locator {
  return page.getByTestId("phone-tab-bar").getByRole("button", { name: label, exact: true });
}

export function phoneView(page: Page, label: string): Locator {
  return page.getByTestId("phone-view-row").getByRole("tab", { name: label, exact: true });
}

export function phoneChoice(page: Page, group: "히트맵 보기" | "수급 보기" | "ETF 보기" | "ETF 상품 보기" | "조건검색 보기"): Locator {
  return page.getByRole("radiogroup", { name: group, exact: true });
}

export async function openPhonePlace(page: Page, name: PhonePlaceName): Promise<void> {
  const [tab, view]: readonly [PhoneTabLabel, string?] = PHONE_PLACE_PATHS[name];
  await phoneTab(page, tab).click();
  await expect(phoneTab(page, tab)).toHaveAttribute("aria-current", "page");
  if (view === undefined) return;
  if (tab === "내 것") {
    await page.getByRole("navigation", { name: "내 것" }).getByRole("button", { name: view, exact: true }).click();
    return;
  }
  await phoneView(page, view).click();
  await expect(phoneView(page, view)).toHaveAttribute("aria-selected", "true");
}

export async function openPhoneSettings(page: Page, row?: "증권사 · 계좌" | "화면 설정"): Promise<void> {
  await openPhonePlace(page, "설정");
  const pane = page.locator("[data-phone-pane='me']");
  await expect(pane).toBeVisible();
  if (row === "증권사 · 계좌") await pane.getByTestId("phone-me-quote-row").click();
  if (row === "화면 설정") await pane.getByTestId("phone-me-account-settings-row").click();
}

export async function openPhoneWatchView(page: Page, name: "목록" | "표" | "지도" | "목록 편집"): Promise<void> {
  await page.getByTestId("phone-watch-view-btn").click();
  const menu = page.getByRole("menu", { name: "보기와 편집" });
  await menu.getByRole(name === "목록 편집" ? "menuitem" : "menuitemradio", { name, exact: true }).click();
  await expect(menu).toHaveCount(0);
}

export async function openPhoneChartMore(page: Page): Promise<Locator> {
  await page.getByTestId("phone-chart-more-tools").click();
  const menu = page.getByRole("menu", { name: "더 보기" });
  await expect(menu).toBeVisible();
  return menu;
}

export async function pickPhoneSearchResult(option: Locator): Promise<void> {
  await option.tap();
}

export async function openPhoneSearch(page: Page): Promise<void> {
  const trigger = page
    .getByTestId("phone-site-header")
    .getByRole("button", { name: "종목 검색", exact: true })
    .filter({ visible: true })
    .first();
  await expect(trigger).toBeVisible();
  await trigger.click();
}

export async function emulateSafeArea(page: Page, inset: SafeAreaInset = SAFE_AREA): Promise<void> {
  await page.addStyleTag({
    content: `:root{--safe-top:${inset.top}px;--safe-right:${inset.right}px;--safe-bottom:${inset.bottom}px;--safe-left:${inset.left}px}`,
  });
}

export async function expectTouchTargets(
  page: Page,
  options: { readonly allow?: readonly string[]; readonly min?: number } = {},
): Promise<void> {
  const allow = options.allow ?? [];
  const min = options.min ?? 44;
  await expect
    .poll(() =>
      page.evaluate(
        ({ selector, allowList, minSize, tolerance }) => {
          const describe = (el: Element): string => {
            const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
            const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
            return `${el.tagName.toLowerCase()}${cls}${label ? `("${label}")` : ""}`;
          };
          const hitsElement = (x: number, y: number, el: Element): boolean => {
            const clampedX = Math.max(0, Math.min(window.innerWidth - 1, x));
            const clampedY = Math.max(0, Math.min(window.innerHeight - 1, y));
            const top = document.elementsFromPoint(clampedX, clampedY)[0];
            return Boolean(top && (el.contains(top) || top.contains(el)));
          };
          const violations: string[] = [];
          for (const el of document.querySelectorAll(selector)) {
            if (el.closest("[inert]")) continue;
            if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true") continue;
            if (allowList.some((rule) => el.matches(rule) || el.closest(rule) !== null)) continue;
            const style = getComputedStyle(el);
            if (style.visibility === "hidden" || style.display === "none" || style.pointerEvents === "none" || Number(style.opacity) === 0) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue;
            const cx = Math.max(0, Math.min(window.innerWidth - 1, rect.left + rect.width / 2));
            const cy = Math.max(0, Math.min(window.innerHeight - 1, rect.top + rect.height / 2));
            if (!hitsElement(cx, cy, el)) continue;
            if (rect.width >= minSize - tolerance && rect.height >= minSize - tolerance) continue;
            const half = minSize / 2 - 1;
            const expandedWidthOk = rect.width >= minSize - tolerance || (hitsElement(cx - half, cy, el) && hitsElement(cx + half, cy, el));
            const expandedHeightOk = rect.height >= minSize - tolerance || (hitsElement(cx, cy - half, el) && hitsElement(cx, cy + half, el));
            if (expandedWidthOk && expandedHeightOk) continue;
            violations.push(`${describe(el)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
          }
          return violations;
        },
        { selector: INTERACTIVE_SELECTOR, allowList: allow, minSize: min, tolerance: TOLERANCE },
      ),
    )
    .toEqual([]);
}

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const violations: string[] = [];
        const viewportWidth = window.innerWidth;
        if (document.documentElement.scrollWidth > viewportWidth) {
          violations.push(`documentElement.scrollWidth=${document.documentElement.scrollWidth} > ${viewportWidth}`);
        }
        const hasHorizontalScrollerAncestor = (el: Element): boolean => {
          let current: Element | null = el.parentElement;
          while (current && current !== document.documentElement) {
            const ox = getComputedStyle(current).overflowX;
            if (ox === "auto" || ox === "scroll") return true;
            current = current.parentElement;
          }
          return false;
        };
        for (const el of document.body.querySelectorAll("*")) {
          if (el.closest("[inert]")) continue;
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (rect.right <= viewportWidth + 1) continue;
          if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
          if (hasHorizontalScrollerAncestor(el)) continue;
          const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
          violations.push(`${el.tagName.toLowerCase()}${cls} right=${Math.round(rect.right)} > ${viewportWidth + 1}`);
        }
        return violations;
      }),
    )
    .toEqual([]);
}

export async function expectEndClearsTabBar(page: Page, root: Locator, inset: SafeAreaInset = SAFE_AREA): Promise<void> {
  await root.evaluate((el) => {
    for (const box of [el, ...el.querySelectorAll("*")]) {
      if (/auto|scroll/.test(getComputedStyle(box).overflowY)) box.scrollTop = box.scrollHeight;
    }
  });
  const covered = await page.getByTestId("phone-tab-bar").evaluate((bar) => window.innerHeight - bar.getBoundingClientRect().top);
  await expectSafeAreaRespected(page, root, { ...inset, bottom: covered });
}

export async function expectSafeAreaRespected(
  _page: Page,
  locator: Locator,
  inset: SafeAreaInset = SAFE_AREA,
): Promise<void> {
  await expect(locator).toBeVisible();
  await expect
    .poll(() =>
      locator.evaluate(
        (root, { selector, bounds, tolerance }) => {
          const describe = (el: Element): string => {
            const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
            return `${el.tagName.toLowerCase()}${label ? `("${label}")` : ""}`;
          };
          const clipToAncestors = (el: Element, raw: DOMRect) => {
            let top = raw.top;
            let bottom = raw.bottom;
            let left = raw.left;
            let right = raw.right;
            let current: Element | null = el.parentElement;
            while (current && current !== document.documentElement) {
              const style = getComputedStyle(current);
              const clipsY = style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "hidden" || style.overflowY === "clip";
              const clipsX = style.overflowX === "auto" || style.overflowX === "scroll" || style.overflowX === "hidden" || style.overflowX === "clip";
              if (clipsY || clipsX) {
                const box = current.getBoundingClientRect();
                if (clipsY) {
                  top = Math.max(top, box.top);
                  bottom = Math.min(bottom, box.bottom);
                }
                if (clipsX) {
                  left = Math.max(left, box.left);
                  right = Math.min(right, box.right);
                }
              }
              if (current === root) break;
              current = current.parentElement;
            }
            return { top, bottom, left, right };
          };
          const candidates: Element[] = [];
          if (root.matches(selector)) candidates.push(root);
          for (const child of root.querySelectorAll(selector)) candidates.push(child);
          const visibleTargets = candidates.filter((el) => {
            if (el.closest("[inert]")) return false;
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
          const targets = visibleTargets.length > 0 ? visibleTargets : [root];
          const maxBottom = window.innerHeight - bounds.bottom;
          const maxRight = window.innerWidth - bounds.right;
          const violations: string[] = [];
          for (const el of targets) {
            const clipped = clipToAncestors(el, el.getBoundingClientRect());
            if (clipped.bottom <= clipped.top || clipped.right <= clipped.left) continue;
            if (clipped.top < bounds.top - tolerance) {
              violations.push(`${describe(el)} top=${Math.round(clipped.top)} < ${bounds.top}`);
            }
            if (clipped.bottom > maxBottom + tolerance) {
              violations.push(`${describe(el)} bottom=${Math.round(clipped.bottom)} > ${maxBottom}`);
            }
            if (clipped.left < bounds.left - tolerance) {
              violations.push(`${describe(el)} left=${Math.round(clipped.left)} < ${bounds.left}`);
            }
            if (clipped.right > maxRight + tolerance) {
              violations.push(`${describe(el)} right=${Math.round(clipped.right)} > ${maxRight}`);
            }
          }
          return violations;
        },
        { selector: INTERACTIVE_SELECTOR, bounds: inset, tolerance: TOLERANCE },
      ),
    )
    .toEqual([]);
}

export async function expectInputsReadable(page: Page, min = 16): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((minSize) => {
        const nonTextTypes = new Set(["hidden", "checkbox", "radio", "range", "color", "button", "submit", "reset"]);
        const violations: string[] = [];
        for (const el of document.querySelectorAll("input, select, textarea")) {
          if (el.closest("[inert]")) continue;
          if (el instanceof HTMLInputElement && nonTextTypes.has(el.type)) continue;
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") continue;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const fontSize = parseFloat(style.fontSize);
          if (fontSize < minSize) {
            const label = el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? el.tagName.toLowerCase();
            violations.push(`${label} fontSize=${fontSize}px < ${minSize}px`);
          }
        }
        return violations;
      }, min),
    )
    .toEqual([]);
}

export async function expectTextSizes(
  page: Page,
  options: { readonly min?: number; readonly rowNameMin?: number } = {},
): Promise<void> {
  const min = options.min ?? 11;
  const rowNameMin = options.rowNameMin ?? 14;
  await expect
    .poll(() =>
      page.evaluate(
        ({ minSize, minRowName }) => {
          const violations: string[] = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const text = node.textContent?.trim();
            if (!text) continue;
            const parent = node.parentElement;
            if (!parent || parent.closest("[inert]") || parent.closest("[aria-hidden='true']")) continue;
            const style = getComputedStyle(parent);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
            const rect = parent.getBoundingClientRect();
            if (rect.width <= 1 || rect.height <= 1) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue;
            const fontSize = parseFloat(style.fontSize);
            if (fontSize < minSize) {
              violations.push(`"${text.slice(0, 24)}" fontSize=${fontSize}px < ${minSize}px`);
            }
          }
          for (const row of document.querySelectorAll("[role='option'], [data-result-row], [data-row]")) {
            if (row.closest("[inert]")) continue;
            const rect = row.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            const nameEl = row.querySelector("b, strong, [data-symbol-name]") ?? row;
            const fontSize = parseFloat(getComputedStyle(nameEl).fontSize);
            if (fontSize < minRowName) {
              const label = (nameEl.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 24);
              violations.push(`row("${label}") fontSize=${fontSize}px < ${minRowName}px`);
            }
          }
          return violations;
        },
        { minSize: min, minRowName: rowNameMin },
      ),
    )
    .toEqual([]);
}
