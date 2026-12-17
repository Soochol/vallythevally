export function isThemeLeader(member: { readonly symbol: string; readonly name: string }, leaders: readonly string[]): boolean {
  const normalized = new Set(leaders.map((item) => item.trim()).filter(Boolean));
  return normalized.has(member.name.trim()) || normalized.has(member.symbol.trim());
}
