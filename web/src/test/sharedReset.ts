const resetters = new Set<() => void>();

export function registerStateResetter(reset: () => void): void {
  resetters.add(reset);
}

export function resetRegisteredState(): void {
  for (const reset of resetters) reset();
}
