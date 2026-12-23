type Accepts<T> = (value: unknown) => value is T;

export interface OptionalField<T> {
  readonly optional: Accepts<T>;
}

type FieldRule<T> = undefined extends T ? OptionalField<Exclude<T, undefined>> : Accepts<T>;

export interface QueryShape<Q> {
  readonly fields: { readonly [K in Exclude<keyof Q, "type">]: FieldRule<Q[K]> };
  readonly settle?: (query: Q) => Q | null;
}

export type QueryShapes<Q extends { readonly type: string }> = {
  readonly [T in Q["type"]]: QueryShape<Extract<Q, { readonly type: T }>>;
};

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export const matches = (pattern: RegExp): Accepts<string> => (value): value is string => typeof value === "string" && pattern.test(value);

export const isIntIn = (min: number, max: number): Accepts<number> => (value): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

export const isOneOf = <T extends string>(values: readonly T[]): Accepts<T> => (value): value is T => (values as readonly unknown[]).includes(value);

export const isNullOr = <T>(accepts: Accepts<T>): Accepts<T | null> => (value): value is T | null => value === null || accepts(value);

export const isBoolean: Accepts<boolean> = (value): value is boolean => typeof value === "boolean";

export function queryReader<Q extends { readonly type: string }>(shapes: QueryShapes<Q>): (raw: unknown) => Q | null {
  const shapeOf = new Map(Object.entries(shapes) as [string, { readonly fields: Record<string, Accepts<unknown> | OptionalField<unknown>>; readonly settle?: (query: Q) => Q | null }][]);
  return (raw) => {
    if (!isRecord(raw) || typeof raw.type !== "string") return null;
    const shape = shapeOf.get(raw.type);
    if (shape === undefined) return null;
    const query: Record<string, unknown> = { type: raw.type };
    for (const [name, rule] of Object.entries(shape.fields)) {
      const value = raw[name];
      if (typeof rule !== "function" && value === undefined) continue;
      if (!(typeof rule === "function" ? rule(value) : rule.optional(value))) return null;
      query[name] = value;
    }
    return shape.settle ? shape.settle(query as Q) : (query as Q);
  };
}
