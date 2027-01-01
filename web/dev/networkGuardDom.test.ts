// @vitest-environment happy-dom
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

let connections = 0;
const server = createServer((_request, response) => response.end("실제 응답"));
server.on("connection", () => connections++);

beforeAll(() => new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready)));
afterAll(() => new Promise<void>((closed) => server.close(() => closed())));
beforeEach(() => {
  connections = 0;
});

const address = (scheme: "http" | "ws") => `${scheme}://127.0.0.1:${(server.address() as AddressInfo).port}/api/quotes`;

test("가짜 fetch가 없으면 요청을 보내지 않고 주소를 알리며 거절한다", async () => {
  await expect(fetch(address("http"))).rejects.toThrow(`시험에서 실제 요청을 막았다: GET ${address("http")}`);
  await expect(fetch("/api/orders", { method: "POST" })).rejects.toThrow("시험에서 실제 요청을 막았다: POST /api/orders");
  expect(connections).toBe(0);
});

test("가짜 fetch를 지운 뒤에 나간 요청도 보내지 않는다", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ from: "fake" }));
  expect(await (await fetch(address("http"))).json()).toEqual({ from: "fake" });
  vi.unstubAllGlobals();
  await expect(fetch(address("http"))).rejects.toThrow("시험에서 실제 요청을 막았다");
  expect(connections).toBe(0);
});

test("fetch를 거치지 않는 HTTP와 WebSocket 연결도 막는다", async () => {
  const httpError = await new Promise<Error | null>((settle) => get(address("http"), () => settle(null)).on("error", settle));
  expect(httpError?.message).toContain("시험에서 실제 연결을 막았다");
  const opened = await new Promise<boolean>((settle) => {
    const socket = new WebSocket(address("ws"));
    socket.onopen = () => settle(true);
    socket.onclose = () => settle(false);
  });
  expect(opened).toBe(false);
  expect(connections).toBe(0);
});
