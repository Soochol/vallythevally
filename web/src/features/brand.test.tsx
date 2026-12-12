import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { BrandLogo, BRAND_WORDMARK } from "./brand";
import { BrandIcon } from "../ui/icons";
import { BrandLink } from "./page-rail/BrandLink";

describe("BrandLogo", () => {
  it("renders accessible wordmark and unified L-1 tick logo", () => {
    const html = renderToStaticMarkup(<BrandLogo />);
    expect(html).toContain(`<span class="sr-only">${BRAND_WORDMARK}</span>`);
    expect(html).toContain('width="36"');
    expect(html).toContain('height="26"');
    expect(html).toContain('viewBox="0 0 36 26"');
    expect(html).toContain('aria-hidden="true"');
    const rects = html.match(/<rect\b[^>]*>/g) ?? [];
    expect(rects).toHaveLength(18);
    expect(rects.filter((rect) => rect.includes('fill="var(--up)"'))).toHaveLength(1);
  });
});

describe("BrandLink", () => {
  it("renders home link with accessible label and title", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <BrandLink />
      </MemoryRouter>,
    );
    expect(html).toContain('href="/home"');
    expect(html).toContain('class="app-brand"');
    expect(html).toContain(`aria-label="${BRAND_WORDMARK}"`);
    expect(html).toContain(`title="${BRAND_WORDMARK} 랜딩 페이지로 이동"`);
    expect(html).toContain(`<span class="sr-only">${BRAND_WORDMARK}</span>`);
  });
});

describe("BrandIcon", () => {
  it("uses var(--up) for the i dot circle", () => {
    const html = renderToStaticMarkup(<BrandIcon />);
    expect(html).toMatch(/<circle\b[^>]*cx="18"[^>]*cy="4\.6"[^>]*r="2\.3"[^>]*fill="var\(--up\)"/);
  });
});
