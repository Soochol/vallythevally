import type { BrowserContext } from "@playwright/test";
import type { Scenario } from "../harness";

export interface AccountRequest {
  readonly path: string;
  readonly screen: string | null;
  readonly session: string | null;
}

export class ScreenAccountGuard {
  readonly accepted: AccountRequest[] = [];
  readonly refused: AccountRequest[] = [];

  static async install(context: BrowserContext, scenario: Scenario): Promise<ScreenAccountGuard> {
    const guard = new ScreenAccountGuard();
    await context.route(/\/v1\/(key-owners\/[a-z]+|device-key|tickets)$/, (route) => {
      const request = route.request();
      const screen = request.headers()["x-vally-account"] ?? null;
      const session = scenario.publicMode.session?.account ?? null;
      const entry = { path: new URL(request.url()).pathname, screen, session };
      if (screen === null || screen === session) {
        guard.accepted.push(entry);
        return route.fallback();
      }
      guard.refused.push(entry);
      return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "account_changed", message: "다른 계정으로 로그인되어 있습니다" }) });
    });
    return guard;
  }

  acceptedFromOtherScreens(): AccountRequest[] {
    return this.accepted.filter((entry) => entry.screen !== entry.session);
  }

  refusedPaths(): string[] {
    return this.refused.map((entry) => entry.path);
  }
}
