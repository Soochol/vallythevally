import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "vitest";

test("DOM이 없는 시험의 fetch도 보내지 않는다", async () => {
  let connections = 0;
  const server = createServer((_request, response) => response.end("실제 응답"));
  server.on("connection", () => connections++);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/quotes`;
  try {
    await expect(fetch(url)).rejects.toThrow(`시험에서 실제 요청을 막았다: GET ${url}`);
    expect(connections).toBe(0);
  } finally {
    server.close();
  }
});
