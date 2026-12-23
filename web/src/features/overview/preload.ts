let pending: Promise<typeof import("./WorkspaceOverview")> | null = null;

export function preloadWorkspaceOverview() {
  return (pending ??= import("./WorkspaceOverview").catch((error: unknown) => {
    pending = null;
    throw error;
  }));
}
