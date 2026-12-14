import type { OrderCommand } from "../../api/generated/OrderCommand";

export type NotedCommand = OrderCommand & { readonly note?: string };
