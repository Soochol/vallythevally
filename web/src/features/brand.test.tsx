import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { BrandLogo, BRAND_WORDMARK } from "./brand";
import { BrandLink } from "./page-rail/BrandLink";

describe("BrandLogo", () => {
  it("renders the three river strands and one drawn letter per character of the accessible name", () => {
    const html = renderToStaticMarkup(<BrandLogo />);
    expect(html).toContain(`<span class="sr-only">${BRAND_WORDMARK}</span>`);
    for (const investor of ["individual", "foreign", "institution"]) expect(html).toContain(`stroke="var(--inv-${investor})"`);
    expect(html.match(/transform="translate\(/g)).toHaveLength(BRAND_WORDMARK.length);
  });
});

describe("BrandLink", () => {
  it("renders home link with accessible label and title", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <BrandLink />
      </MemoryRouter>,
    );
    expect(html).toContain('href="/"');
    expect(html).toContain('class="app-brand"');
    expect(html).toContain(`aria-label="${BRAND_WORDMARK}"`);
    expect(html).toContain('title="시장으로 이동"');
    expect(html).toContain(`<span class="sr-only">${BRAND_WORDMARK}</span>`);
  });
});
