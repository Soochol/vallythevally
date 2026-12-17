const resetters = new Set<() => void>();
let domTeardown: (() => void) | null = null;

export function registerStateResetter(reset: () => void): void {
  resetters.add(reset);
}

export function registerDomTeardown(teardown: () => void): void {
  domTeardown = teardown;
}

export function resetRegisteredState(): void {
  domTeardown?.();
  for (const reset of resetters) reset();
}
