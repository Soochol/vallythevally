import { formatCount } from "./marketFormat";

export const MISSING_COUNT = "-";

export const formatOptionalCount = (count: number | null): string => (count === null ? MISSING_COUNT : formatCount(count));