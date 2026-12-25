import type { CustomIndicator } from "./generated/CustomIndicator";
import type { CustomIndicatorInput } from "./generated/CustomIndicatorInput";
import { deleteJson, getJson, putJson } from "./http";

const CUSTOM_INDICATORS_PATH = "/api/setup/custom-indicators";
const customIndicatorPath = (id: string) => `${CUSTOM_INDICATORS_PATH}/${encodeURIComponent(id)}`;

export const fetchCustomIndicators = (signal?: AbortSignal) => getJson<CustomIndicator[]>(CUSTOM_INDICATORS_PATH, signal);
export const saveCustomIndicator = (input: CustomIndicatorInput, keepalive?: boolean) => putJson<CustomIndicator>(customIndicatorPath(input.id), input, { keepalive });
export const deleteCustomIndicator = (id: string) => deleteJson(customIndicatorPath(id));
