import { createValueStore } from "../lib/valueStore";

export const unseenAlertTitle = createValueStore<string | null>(null);
