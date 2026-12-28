const COPY_KEY_IS_OPTION = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const COPY_KEY_NAME = COPY_KEY_IS_OPTION ? "Option" : "Ctrl";

export const copyKeyHeld = (event: { readonly altKey: boolean; readonly ctrlKey: boolean }): boolean => (COPY_KEY_IS_OPTION ? event.altKey : event.ctrlKey);
