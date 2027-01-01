const FALLBACK_APP_VERSION = "0.1.0";

export const APP_VERSION: string = typeof __APP_VERSION__ === "string" && __APP_VERSION__.trim() !== "" ? __APP_VERSION__.trim() : FALLBACK_APP_VERSION;
