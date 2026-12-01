import { expect, test } from "vitest";
import { feedHubUrl, readFeedHubUrl } from "./config";

test("시세 허브 주소는 wss이거나 loopback의 ws일 때만 켠다", () => {
  expect(feedHubUrl("wss://rt.tikk.trading/v1/feed")).toBe("wss://rt.tikk.trading/v1/feed");
  expect(feedHubUrl("ws://127.0.0.1:9000/v1/feed")).toBe("ws://127.0.0.1:9000/v1/feed");
  for (const bad of [null, "", "nope", "ws://rt.tikk.trading/v1/feed", "https://rt.tikk.trading/v1/feed", "wss://rt.tikk.trading/v1/feed?ticket=x"]) expect(feedHubUrl(bad)).toBeNull();
  expect(readFeedHubUrl(null)).toBeNull();
  expect(readFeedHubUrl({ querySelector: () => ({ content: "wss://rt.tikk.trading/v1/feed" }) } as unknown as Document)).toBe("wss://rt.tikk.trading/v1/feed");
});
