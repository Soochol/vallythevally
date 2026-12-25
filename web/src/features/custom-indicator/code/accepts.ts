export type Accepts = (source: string) => boolean;

export const keptValid = (before: string, after: string, accepts: Accepts) => accepts(after) || !accepts(before);
