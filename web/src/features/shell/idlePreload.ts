const FALLBACK_DELAY_MS = 2_000;

export function preloadWhenIdle(preloads: readonly (() => void)[]): void {
  const run = () => preloads.forEach((preload) => preload());
  if (typeof requestIdleCallback === "function") requestIdleCallback(run);
  else setTimeout(run, FALLBACK_DELAY_MS);
}
