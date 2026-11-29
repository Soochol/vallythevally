export const BRAND_WORDMARK = "tikk";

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
