export interface TodayOpenReading {
  readonly scope: string;
  readonly quantity: number;
  readonly balanceAt: number;
  readonly fillsAt: number;
}

export interface TodayOpen {
  readonly scope: string;
  readonly quantity: number;
  readonly contested: { readonly quantity: number; readonly since: number } | null;
}

export function settleTodayOpen(settled: TodayOpen | null, { scope, quantity, balanceAt, fillsAt }: TodayOpenReading): TodayOpen {
  if (settled === null || settled.scope !== scope) return { scope, quantity, contested: null };
  if (settled.quantity === quantity) return settled.contested === null ? settled : { ...settled, contested: null };
  if (settled.contested?.quantity !== quantity) return { ...settled, contested: { quantity, since: Math.max(balanceAt, fillsAt) } };
  return Math.min(balanceAt, fillsAt) > settled.contested.since ? { scope, quantity, contested: null } : settled;
}
