import { describe, expect, test, vi } from "vitest";
import { EngineHost, HTTP_TIMEOUT_MS } from "./host";
import { makeRig } from "./testkit";
import type { EngineHttpCall, EngineOutput } from "./types";

const TOKEN = "SYNTH-TOKEN-host-test";

const call = (patch: Partial<EngineHttpCall> = {}): EngineOutput => ({ type: "http", value: { id: 7, path: "/oauth2/token", apiId: "au10001", token: null, body: '{"grant_type":"client_credentials"}', ...patch } });

const answered = (status: number, body: string) => Promise.resolve({ status, text: () => Promise.resolve(body) });

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

describe("엔진 실행기", () => {
  test("http 출력은 base+path로 POST하고 api-id·content-type을 달며, 토큰이 있을 때만 Bearer를 단다", async () => {
    const rig = makeRig();
    const host = new EngineHost(rig.deps(() => answered(200, '{"token":"x"}')), (event) => rig.events.push(event));
    rig.engine.reply([call()]).reply([call({ id: 8, path: "/api/dostk/stkinfo", apiId: "ka10001", token: TOKEN })]);
    host.dispatch({ type: "tick" });
    host.dispatch({ type: "tick" });
    await settle();
    expect(rig.fetched.map((item) => item.url)).toEqual(["https://rest.synthetic.test/oauth2/token", "https://rest.synthetic.test/api/dostk/stkinfo"]);
    expect(rig.fetched[0]!.init.method).toBe("POST");
    expect(rig.fetched[0]!.init.headers).toEqual({ "api-id": "au10001", "content-type": "application/json;charset=UTF-8" });
    expect(rig.fetched[1]!.init.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const answers = rig.engine.inputs.filter((item) => item.input.type === "http").map((item) => item.input.value);
    expect(answers).toEqual([
      { id: 7, result: { type: "answered", status: 200, body: '{"token":"x"}' } },
      { id: 8, result: { type: "answered", status: 200, body: '{"token":"x"}' } },
    ]);
  });

  test("이어 읽기 키는 cont-yn·next-key 헤더로 보내고, 응답의 같은 헤더는 nextKey로 엔진에 돌려준다", async () => {
    const rig = makeRig();
    const answers = [
      { status: 200, headers: new Headers({ "cont-yn": "Y", "next-key": "NEXT-1" }), text: () => Promise.resolve("{}") },
      { status: 200, headers: new Headers({ "cont-yn": "N", "next-key": "STALE" }), text: () => Promise.resolve("{}") },
      { status: 200, text: () => Promise.resolve("{}") },
    ];
    const host = new EngineHost(rig.deps(() => Promise.resolve(answers.shift()!)), () => undefined);
    rig.engine.reply([call({ id: 1, apiId: "ka10075", token: TOKEN })]).reply([call({ id: 2, apiId: "ka10075", token: TOKEN, continueKey: "NEXT-1" })]).reply([call({ id: 3 })]);
    for (let i = 0; i < 3; i += 1) host.dispatch({ type: "tick" });
    await settle();
    expect(rig.fetched[0]!.init.headers["cont-yn"]).toBeUndefined();
    expect(rig.fetched[1]!.init.headers).toMatchObject({ "cont-yn": "Y", "next-key": "NEXT-1" });
    const results = rig.engine.inputs.filter((item) => item.input.type === "http").map((item) => item.input.value);
    expect(results).toEqual([
      { id: 1, result: { type: "answered", status: 200, body: "{}", nextKey: "NEXT-1" } },
      { id: 2, result: { type: "answered", status: 200, body: "{}" } },
      { id: 3, result: { type: "answered", status: 200, body: "{}" } },
    ]);
  });

  test("실패는 연결·응답 대기(시간 초과 포함)·본문 읽기 단계로 가려 엔진에 돌려준다", async () => {
    const rig = makeRig();
    const results: unknown[] = [];
    const modes = ["connect", "read_body", "timeout"] as const;
    let index = 0;
    const host = new EngineHost(
      rig.deps((_url, init) => {
        const mode = modes[index++]!;
        if (mode === "connect") return Promise.reject(new TypeError("failed"));
        if (mode === "read_body") return Promise.resolve({ status: 200, text: () => Promise.reject(new TypeError("cut")) });
        return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      }),
      () => undefined,
    );
    for (const id of [1, 2, 3]) rig.engine.reply([call({ id })]);
    for (let i = 0; i < 3; i += 1) host.dispatch({ type: "tick" });
    await settle();
    rig.clock.advance(HTTP_TIMEOUT_MS);
    await settle();
    for (const item of rig.engine.inputs) if (item.input.type === "http") results.push(item.input.value);
    expect(results).toEqual([
      { id: 1, result: { type: "failed", stage: "connect", timedOut: false } },
      { id: 2, result: { type: "failed", stage: "read_body", timedOut: false } },
      { id: 3, result: { type: "failed", stage: "await_response", timedOut: true } },
    ]);
  });

  test("주문 경로의 네트워크 오류는 보냈는지 알 수 없어 응답 대기 단계로 돌려주고, 그 밖의 경로는 연결 단계로 둔다", async () => {
    const rig = makeRig();
    const host = new EngineHost(
      rig.deps(() => Promise.reject(new TypeError("reset"))),
      () => undefined,
    );
    rig.engine.reply([call({ id: 1, path: "/api/dostk/ordr", apiId: "kt10000" }), call({ id: 2, path: "/api/dostk/acnt", apiId: "ka10075" })]);
    host.dispatch({ type: "tick" });
    await settle();
    const results = rig.engine.inputs.flatMap((item) => (item.input.type === "http" ? [item.input.value] : []));
    expect(results).toEqual([
      { id: 1, result: { type: "failed", stage: "await_response", timedOut: false } },
      { id: 2, result: { type: "failed", stage: "connect", timedOut: false } },
    ]);
  });

  test("한 키에 소켓 하나: 열림·프레임·닫힘을 엔진에 넣고, 엔진이 닫은 소켓은 닫힘을 되돌리지 않는다", () => {
    const rig = makeRig();
    const host = new EngineHost(rig.deps(() => answered(200, "{}")), () => undefined);
    rig.engine.reply([{ type: "ws_open", value: { key: "K1" } }]);
    host.dispatch({ type: "tick" });
    const socket = rig.sockets[0]!;
    expect(socket.url).toBe("wss://ws.synthetic.test/socket");
    rig.engine.reply([{ type: "ws_send", value: { key: "K1", text: "LOGIN" } }]);
    socket.open();
    expect(rig.engine.inputs.at(-1)!.input).toEqual({ type: "ws_opened", value: { key: "K1" } });
    rig.engine.reply([]);
    socket.receive("FRAME");
    expect(rig.engine.inputs.at(-1)!.input).toEqual({ type: "ws_frame", value: { key: "K1", text: "FRAME" } });
    expect(socket.sent).toEqual(["LOGIN"]);
    rig.engine.reply([{ type: "ws_close", value: { key: "K1" } }]);
    host.dispatch({ type: "tick" });
    expect(socket.closed).toBe(true);
    const before = rig.engine.inputs.length;
    socket.drop();
    socket.receive("LATE");
    expect(rig.engine.inputs.length).toBe(before);
    expect(host.openSockets()).toBe(0);
  });

  test("소켓이 스스로 끊기면 닫힘을 엔진에 알린다", () => {
    const rig = makeRig();
    const host = new EngineHost(rig.deps(() => answered(200, "{}")), () => undefined);
    rig.engine.reply([{ type: "ws_open", value: { key: "K1" } }]);
    host.dispatch({ type: "tick" });
    rig.sockets[0]!.open();
    rig.sockets[0]!.drop();
    expect(rig.engine.inputs.at(-1)!.input).toEqual({ type: "ws_closed", value: { key: "K1" } });
  });

  test("깨우는 타이머는 하나만 두고, 시각이 되면 tick을 넣고 다음 시각으로 다시 건다", () => {
    const rig = makeRig();
    const host = new EngineHost(rig.deps(() => answered(200, "{}")), () => undefined);
    rig.engine.wakeAt = rig.clock.nowMs + 500;
    host.dispatch({ type: "tick" });
    host.dispatch({ type: "tick" });
    host.dispatch({ type: "tick" });
    expect(rig.clock.pending).toBe(1);
    rig.engine.wakeAt = rig.clock.nowMs + 1_500;
    rig.clock.advance(500);
    expect(rig.engine.inputs.length).toBe(4);
    expect(rig.clock.pending).toBe(1);
    rig.engine.wakeAt = undefined;
    rig.clock.advance(1_500);
    expect(rig.clock.pending).toBe(0);
  });

  test("이벤트 출력은 순서대로 밖으로 내고, 토큰이나 본문은 콘솔에 쓰지 않는다", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    const rig = makeRig();
    const host = new EngineHost(rig.deps(() => answered(200, "BODY-SYNTH")), (event) => rig.events.push(event));
    rig.engine.reply([{ type: "event", value: { type: "key", key: "K1", view: { type: "issuing" } } }, call({ token: TOKEN })]);
    host.dispatch({ type: "tick" });
    await settle();
    expect(rig.events).toEqual([{ type: "key", key: "K1", view: { type: "issuing" } }]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    spies.forEach((spy) => spy.mockRestore());
  });

  test("dispose하면 소켓을 닫고 타이머를 치우며 더는 입력을 받지 않는다", () => {
    const rig = makeRig();
    const host = new EngineHost(rig.deps(() => answered(200, "{}")), () => undefined);
    rig.engine.wakeAt = rig.clock.nowMs + 10;
    rig.engine.reply([{ type: "ws_open", value: { key: "K1" } }]);
    host.dispatch({ type: "tick" });
    host.dispose();
    expect(rig.sockets[0]!.closed).toBe(true);
    expect(rig.clock.pending).toBe(0);
    const before = rig.engine.inputs.length;
    host.dispatch({ type: "tick" });
    expect(rig.engine.inputs.length).toBe(before);
  });
});
