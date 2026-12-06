let cancelActive: (() => void) | null = null;

export function registerNicknameEditCancel(cancel: () => void): () => void {
  cancelActive = cancel;
  return () => {
    if (cancelActive === cancel) cancelActive = null;
  };
}

export function cancelNicknameEdit(): boolean {
  if (cancelActive === null) return false;
  const cancel = cancelActive;
  cancelActive = null;
  cancel();
  return true;
}
