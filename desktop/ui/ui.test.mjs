import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const UI_DIR = dirname(fileURLToPath(import.meta.url));

function makeDom(ids) {
  const elements = new Map();
  for (const id of ids) {
    const listeners = new Map();
    elements.set(id, {
      id,
      textContent: "",
      hidden: false,
      disabled: false,
      value: 0,
      max: 0,
      onclick: null,
      addEventListener: (event, fn) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      click: async () => {
        if (typeof elements.get(id).onclick === "function") await elements.get(id).onclick();
        for (const fn of listeners.get("click") ?? []) await fn();
      },
    });
  }
  const classListSet = new Set();
  const docListeners = new Map();
  const document = {
    body: {
      classList: {
        add: (name) => classListSet.add(name),
        remove: (name) => classListSet.delete(name),
        toggle: (name, force) => (force ? classListSet.add(name) : classListSet.delete(name)),
        contains: (name) => classListSet.has(name),
      },
    },
    getElementById: (id) => elements.get(id) ?? null,
    addEventListener: (name, fn) => docListeners.set(name, fn),
  };
  return { elements, document, classListSet };
}

function makeFakeTimers() {
  let nextId = 1;
  const scheduled = new Map();
  const setTimeout = (fn, ms) => {
    const id = nextId++;
    scheduled.set(id, { fn, ms });
    return id;
  };
  const clearTimeout = (id) => {
    scheduled.delete(id);
  };
  const flushTimers = async () => {
    const entries = [...scheduled.entries()];
    scheduled.clear();
    for (const [, entry] of entries) await entry.fn();
  };
  return { setTimeout, clearTimeout, scheduled, flushTimers };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function runScript(filename, { ids, invoke }) {
  const dom = makeDom(ids);
  const timers = makeFakeTimers();
  const window = {
    __TAURI__: { core: { invoke } },
    addEventListener: () => {},
  };
  const context = vm.createContext({
    window,
    document: dom.document,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });
  const code = readFileSync(join(UI_DIR, filename), "utf8");
  vm.runInContext(code, context, { filename });
  return { ...dom, ...timers };
}

describe("desktop/ui/start.js", () => {
  test("B12: 두 번째 이후 connection_status 폴링이 거부돼도 실패 화면과 다시 시도 단추를 보이고 재시도로 복구한다", async () => {
    let calls = 0;
    const rig = runScript("start.js", {
      ids: ["headline", "detail", "retry"],
      invoke: async (cmd) => {
        if (cmd === "connection_status") {
          calls += 1;
          if (calls === 1) return { state: "connecting" };
          if (calls === 2) throw new Error("ipc lost");
          return { state: "connected" };
        }
        if (cmd === "retry_connection") return undefined;
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    });

    await flushMicrotasks();
    assert.equal(calls, 1);
    assert.equal(rig.elements.get("headline").textContent, "서버에 연결하는 중");
    assert.equal(rig.scheduled.size, 1);

    await rig.flushTimers();
    await flushMicrotasks();
    assert.equal(calls, 2);
    assert.equal(rig.elements.get("headline").textContent, "서버에 연결할 수 없습니다");
    assert.equal(rig.elements.get("retry").hidden, false);
    assert.equal(rig.classListSet.has("failed"), true);

    await rig.elements.get("retry").click();
    await rig.flushTimers();
    await flushMicrotasks();
    assert.equal(calls, 3);
    assert.equal(rig.scheduled.size, 0);
  });
});

describe("desktop/ui/update.js", () => {
  test("B12: 두 번째 이후 update_status 폴링이 거부되면 오류 화면과 다시 시도 단추를 보인다", async () => {
    let calls = 0;
    const rig = runScript("update.js", {
      ids: ["headline", "detail", "notes", "progress", "primary", "secondary"],
      invoke: async (cmd) => {
        if (cmd === "update_status") {
          calls += 1;
          if (calls === 1) return { state: "downloading", received: 1024, total: 2048 };
          if (calls === 2) throw new Error("bridge dropped");
          return { state: "current" };
        }
        if (cmd === "dismiss_update_notice") return undefined;
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    });

    await flushMicrotasks();
    assert.equal(rig.elements.get("headline").textContent, "새 판을 받는 중");
    assert.equal(rig.scheduled.size, 1);

    await rig.flushTimers();
    await flushMicrotasks();
    assert.equal(rig.elements.get("headline").textContent, "업데이트 상태를 읽지 못했습니다");
    assert.match(rig.elements.get("detail").textContent, /bridge dropped/);
    assert.equal(rig.elements.get("primary").hidden, false);
    assert.equal(rig.elements.get("primary").textContent, "다시 시도");
    assert.equal(rig.scheduled.size, 0);

    await rig.elements.get("primary").click();
    await flushMicrotasks();
    assert.equal(calls, 3);
    assert.equal(rig.elements.get("headline").textContent, "업데이트가 없습니다");
    assert.equal(rig.scheduled.size, 0);
  });

  test("B12: install_update가 거부되면 오류를 삼키지 않고 설치 실패 화면을 보이며 닫기 시 폴링을 멈춘다", async () => {
    const invoked = [];
    const rig = runScript("update.js", {
      ids: ["headline", "detail", "notes", "progress", "primary", "secondary"],
      invoke: async (cmd) => {
        invoked.push(cmd);
        if (cmd === "update_status") return { state: "available", version: "2.0.0", notes: "" };
        if (cmd === "install_update") throw new Error("signature mismatch");
        if (cmd === "dismiss_update_notice") return undefined;
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    });

    await flushMicrotasks();
    assert.equal(rig.elements.get("headline").textContent, "새 판 2.0.0이 나왔습니다");
    assert.equal(rig.scheduled.size, 0);

    await rig.elements.get("primary").click();
    await flushMicrotasks();
    assert.equal(rig.elements.get("headline").textContent, "새 판을 설치하지 못했습니다");
    assert.match(rig.elements.get("detail").textContent, /signature mismatch/);

    await rig.elements.get("secondary").click();
    await flushMicrotasks();
    assert.ok(invoked.includes("dismiss_update_notice"));
    assert.equal(rig.scheduled.size, 0);
  });
});
