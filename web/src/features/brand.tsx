export const BRAND_WORDMARK = "tikk";

const K_GLYPH_PATH = "M108 0H446V332L518 416L784 0H1174L768 614L1158 1086H774L460 692H446V1448H108Z";

const L1_TICKS: readonly { x: number; height: number; up?: true }[] = [
  { x: 0, height: 1 },
  { x: 2, height: 2 },
  { x: 4, height: 1 },
  { x: 6, height: 2 },
  { x: 8, height: 3 },
  { x: 10, height: 5, up: true },
  { x: 12, height: 2 },
  { x: 14, height: 1 },
  { x: 16, height: 3 },
  { x: 18, height: 2 },
  { x: 20, height: 1 },
  { x: 22, height: 2 },
  { x: 24, height: 3 },
  { x: 26, height: 1 },
  { x: 28, height: 2 },
  { x: 30, height: 1 },
  { x: 32, height: 2 },
  { x: 34, height: 3 },
];

export function BrandLogo() {
  return (
    <>
      <svg width={36} height={26} viewBox="0 0 36 26" aria-hidden="true">
        <g transform="translate(0 18)" fill="currentColor">
          <path transform="translate(0.000 0) scale(0.009766 -0.009766)" d="M714 1086H516V1346H180V1086H34V838H180V302C178 82 322 -16 560 -16C640 -16 696 -8 728 -4V254C690 252 636 248 608 250C550 252 516 272 516 340V838H714Z" />
          <path transform="translate(7.417 0) scale(0.009766 -0.009766)" d="M108 0H446V1086H108Z" />
          <path transform="translate(12.627 0) scale(0.009766 -0.009766)" d={K_GLYPH_PATH} />
          <path transform="translate(23.873 0) scale(0.009766 -0.009766)" d={K_GLYPH_PATH} />
          <circle cx="10.122" cy="-15.109" r="2.000" />
        </g>
        {L1_TICKS.map((tick) => (
          <rect
            key={tick.x}
            x={tick.x}
            y={26 - tick.height}
            width={1}
            height={tick.height}
            fill={tick.up ? "var(--up)" : "currentColor"}
            fillOpacity={tick.up ? undefined : 0.45}
          />
        ))}
      </svg>
      <span className="sr-only">{BRAND_WORDMARK}</span>
    </>
  );
}

export function BrandWordmark({ className }: { className?: string }) {
  const classes = className ? `brand-wordmark ${className}` : "brand-wordmark";
  const dotIndex = BRAND_WORDMARK.indexOf("i");
  if (dotIndex < 0) return <span className={classes}>{BRAND_WORDMARK}</span>;
  const before = BRAND_WORDMARK.slice(0, dotIndex);
  const after = BRAND_WORDMARK.slice(dotIndex + 1);
  return (
    <span className={classes}>
      <span className="sr-only">{BRAND_WORDMARK}</span>
      <span aria-hidden="true">
        {before}
        <span className="brand-idot">ı</span>
        {after}
      </span>
    </span>
  );
}
