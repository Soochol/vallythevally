import { describe, expect, test } from "vitest";
import { checkPublicIp, PUBLIC_IP_URL } from "./publicIp";

const answer = (ok: boolean, text: string) => () => Promise.resolve({ ok, text: () => Promise.resolve(text) });

describe("공인 IP 확인", () => {
  test("확인 서비스를 쿠키·참조 주소 없이 한 번 부르고, 줄바꿈을 뗀 IPv4만 받는다", async () => {
    const calls: { url: string; init: unknown }[] = [];
    const fetcher = (url: string, init: unknown) => {
      calls.push({ url, init });
      return answer(true, "203.0.113.7\n")();
    };
    expect(await checkPublicIp({ fetch: fetcher as never })).toBe("203.0.113.7");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(PUBLIC_IP_URL);
    expect(calls[0]!.init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
  });

  test("IPv4가 아닌 응답, 오류 응답, 네트워크 오류는 모두 null이다", async () => {
    for (const text of ["", "<html>", "999.1.1.1", "1.2.3", "2001:db8::1"]) expect(await checkPublicIp({ fetch: answer(true, text) }), text).toBeNull();
    expect(await checkPublicIp({ fetch: answer(false, "1.2.3.4") })).toBeNull();
    expect(await checkPublicIp({ fetch: () => Promise.reject(new TypeError("down")) })).toBeNull();
  });
});
