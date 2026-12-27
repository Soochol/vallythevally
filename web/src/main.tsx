import "./styles/index.css";
import { installAppApiSession } from "./session/apiSession";
import { serverModeProbe } from "./session/modeProbe";
import { startServerModeMidnightRefresh } from "./session/serverModeLoad";
import { startVisitorAccessWatch } from "./session/visitorAccessWatch";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, type ReactElement, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, useLocation } from "react-router";
import type { SymbolInfo } from "./api/generated/SymbolInfo";
import { symbolInfoQuery } from "./api/queries";
import { retryDelay, shouldRetry } from "./api/retry";
import { ChartRoute } from "./App";
import { takeLoginFailure } from "./lib/loginFailure";
import { holdLoginToken, LOGIN_PATH } from "./lib/loginLink";
import { FORMER_HOME_PATH, pageOfPath, pathOfPage } from "./features/page-rail/pages";
import { COLLECTOR_PATH, SOLO_PATHS, type SoloPath, STAGE_PATHS, UNKNOWN_PATH } from "./features/page-rail/routePaths";
import { installBrowserContextMenuGuard } from "./features/shell/browserContextMenu";
import { ShellErrorBoundary } from "./features/shell/ShellErrorBoundary";
import { WINDOW_KIND_VIEWS } from "./features/workspace/windowKindViews";
import { initJournalHistoryCacheLifecycle } from "./journal/historyCache";
import { DESKTOP_QUERY } from "./lib/media";
import { boot } from "./persist/boot";
import { scriptCompiles } from "./public-mode/sourceCheck";
import { loadAccount } from "./session/accountApi";
import { start } from "./persist/start";
import { useAccountStore } from "./stores/account";
import { usePersistStore } from "./stores/persist";
import { readNxtEnabledFrom, startRealtime } from "./stores/realtime";

const LoginScreen = lazy(() => import("./features/email-login/LoginScreen").then((module) => ({ default: module.LoginScreen })));
const CollectorPage = lazy(() => import("./features/collector-board/CollectorPage").then((module) => ({ default: module.CollectorPage })));

installAppApiSession(scriptCompiles);
if (pageOfPath(location.pathname) === "workspace" && matchMedia(DESKTOP_QUERY).matches) WINDOW_KIND_VIEWS.chart.content.preload();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, e) => shouldRetry(count, e),
      retryDelay: (count, e) => retryDelay(count, e),
      refetchOnWindowFocus: false,
    },
  },
});
readNxtEnabledFrom((code) => queryClient.getQueryData<SymbolInfo>(symbolInfoQuery(code).queryKey)?.nxtEnabled);

const loginFailure = takeLoginFailure(new URL(location.href));
if (loginFailure) {
  history.replaceState(history.state, "", loginFailure.cleaned);
  useAccountStore.getState().showLoginFailure(loginFailure.text);
}

holdLoginToken(new URL(location.href), history);

const serverMode = await serverModeProbe;

installBrowserContextMenuGuard();

// React 밖에서 한 번만 되살린다. StrictMode가 효과를 두 번 부르더라도 복원은 한 번이다.
void start();
initJournalHistoryCacheLifecycle();
startRealtime(serverMode);
startVisitorAccessWatch(() => startRealtime("public"));
startServerModeMidnightRefresh(undefined, {
  onModeChange: (kind) => {
    startRealtime(kind);
    if (kind === "public") {
      void loadAccount()
        .then(() => {
          if (useAccountStore.getState().status?.state === "signed_in" && usePersistStore.getState().phase.kind === "offline") {
            void boot();
          }
        })
        .catch(() => {});
    }
  },
});

function FormerHomeRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: pathOfPage("home"), search }} replace />;
}

const SOLO_PAGES: Record<SoloPath, ReactElement> = {
  [LOGIN_PATH]: <ShellErrorBoundary><Suspense fallback={null}><LoginScreen /></Suspense></ShellErrorBoundary>,
  [COLLECTOR_PATH]: <ShellErrorBoundary><Suspense fallback={null}><CollectorPage /></Suspense></ShellErrorBoundary>,
  [FORMER_HOME_PATH]: <FormerHomeRedirect />,
  [UNKNOWN_PATH]: <Navigate to="/" replace />,
};

const router = createBrowserRouter([
  { element: <ShellErrorBoundary><ChartRoute /></ShellErrorBoundary>, children: STAGE_PATHS.map((path) => ({ path })) },
  ...SOLO_PATHS.map((path) => ({ path, element: SOLO_PAGES[path] })),
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
