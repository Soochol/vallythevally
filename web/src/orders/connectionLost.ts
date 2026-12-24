import { ApiRequestError } from "../api/http";
import { OrderRefused } from "./orders";

export const isConnectionLost = (error: unknown): boolean =>
  error instanceof OrderRefused
    ? error.error.code === "broker_unavailable" && !error.manualActionRequired
    : error instanceof ApiRequestError && error.code === "network";
