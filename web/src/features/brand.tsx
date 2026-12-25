export const BRAND_WORDMARK = "retrading";

const SYMBOL_STRANDS: readonly { path: string; color: string }[] = [
  { path: "M22 102V60A42 42 0 0 1 64 18H98", color: "var(--inv-individual)" },
  { path: "M38 102V60A26 26 0 0 1 64 34H86", color: "var(--inv-foreign)" },
  { path: "M54 102V60A10 10 0 0 1 64 50H74", color: "var(--inv-institution)" },
];

const WORDMARK_WIDTH = 638;
const WORDMARK_HEIGHT = 140;

const WORDMARK_LETTERS: readonly { x: number; path: string }[] = [
  { x: 11, path: "M0 100V40M0 70A30 30 0 0 1 28 40" },
  { x: 68, path: "M0 70H60A30 30 0 1 0 51.2 91.2" },
  { x: 168, path: "M0 14V78A22 22 0 0 0 22 100H26M-13 40H24" },
  { x: 221, path: "M0 100V40M0 70A30 30 0 0 1 28 40" },
  { x: 278, path: "M60 40V100M30 40A30 30 0 1 0 30 100A30 30 0 1 0 30 40" },
  { x: 365, path: "M60 8V100M30 40A30 30 0 1 0 30 100A30 30 0 1 0 30 40" },
  { x: 452, path: "M0 40V100M0 12V12.1" },
  { x: 479, path: "M0 100V40M0 70A30 30 0 0 1 60 70V100" },
  { x: 566, path: "M60 40V104A28 28 0 0 1 9 119M30 40A30 30 0 1 0 30 100A30 30 0 1 0 30 40" },
];

export function BrandStrands({ transform }: { transform?: string }) {
  return (
    <g fill="none" strokeWidth={12} strokeLinecap="round" transform={transform}>
      {SYMBOL_STRANDS.map((strand) => (
        <path key={strand.color} d={strand.path} stroke={strand.color} />
      ))}
    </g>
  );
}

export function BrandSymbol({ size = 24 }: { size?: number }) {
  return (
    <svg className="brand-symbol" width={size} height={size} viewBox="10 10 100 100" aria-hidden="true">
      <BrandStrands />
    </svg>
  );
}

export function BrandWordmark({ className }: { className?: string }) {
  return (
    <span className={className ? `brand-wordmark ${className}` : "brand-wordmark"}>
      <svg viewBox={`0 0 ${WORDMARK_WIDTH} ${WORDMARK_HEIGHT}`} aria-hidden="true">
        <g fill="none" stroke="currentColor" strokeWidth={11} strokeLinecap="round" strokeLinejoin="round">
          {WORDMARK_LETTERS.map((letter) => (
            <path key={letter.x} transform={`translate(${letter.x} 0)`} d={letter.path} />
          ))}
        </g>
      </svg>
      <span className="sr-only">{BRAND_WORDMARK}</span>
    </span>
  );
}

export function BrandLogo() {
  return (
    <span className="brand-logo">
      <BrandSymbol />
      <BrandWordmark />
    </span>
  );
}
