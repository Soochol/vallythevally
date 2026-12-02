export type Check = (value: unknown) => boolean;

export const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
export const isBoolean: Check = (x) => typeof x === "boolean";
export const oneOf =
  (allowed: Readonly<Record<string, true>>): Check =>
  (x) =>
    typeof x === "string" && Object.hasOwn(allowed, x);
