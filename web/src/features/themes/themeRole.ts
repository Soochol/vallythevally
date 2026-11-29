export interface ThemeMemberRole {
  readonly label: string;
  readonly isLeader: boolean;
}

export function resolveThemeMemberRole(
  member: { readonly symbol: string; readonly name: string },
  leaders: readonly string[],
  index: number,
): ThemeMemberRole {
  const normalized = new Set(leaders.map((item) => item.trim()).filter(Boolean));
  const isLeader = normalized.has(member.name.trim()) || normalized.has(member.symbol.trim());
  return {
    label: isLeader ? "주도" : String(index + 1),
    isLeader,
  };
}
