import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");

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
        const element = elements.get(id);
        if (element.disabled) return;
        if (typeof element.onclick === "function") await element.onclick();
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
  const winListeners = new Map();
  const window = {
    __TAURI__: { core: { invoke } },
    addEventListener: (name, fn) => {
      const list = winListeners.get(name) ?? [];
      list.push(fn);
      winListeners.set(name, list);
    },
  };
  const context = vm.createContext({
    window,
    document: dom.document,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  });
  const code = readFileSync(join(UI_DIR, filename), "utf8");
  vm.runInContext(code, context, { filename });
  const dispatchWindow = (event) => {
    for (const fn of winListeners.get(event) ?? []) fn();
  };
  return { ...dom, ...timers, dispatchWindow };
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

  test("새 판 번호의 끝 숫자에 맞는 조사를 붙인다", async () => {
    for (const [version, headline] of [["0.1.25", "새 판 0.1.25가 나왔습니다"], ["0.1.26", "새 판 0.1.26이 나왔습니다"]]) {
      const rig = runScript("update.js", {
        ids: ["headline", "detail", "notes", "progress", "primary", "secondary"],
        invoke: async () => ({ state: "available", version, notes: "" }),
      });
      await flushMicrotasks();
      assert.equal(rig.elements.get("headline").textContent, headline);
    }
  });

  test("M4: install_update 진행 중 연타해도 한 번만 호출되고 실패 뒤 낡은 폴링 응답은 버린다", async () => {
    let installCalls = 0;
    let rejectInstall;
    let resolveStalePoll;
    let statusCalls = 0;
    const rig = runScript("update.js", {
      ids: ["headline", "detail", "notes", "progress", "primary", "secondary"],
      invoke: (cmd) => {
        if (cmd === "update_status") {
          statusCalls += 1;
          if (statusCalls === 1) return Promise.resolve({ state: "available", version: "2.0.0", notes: "" });
          return new Promise((resolve) => {
            resolveStalePoll = resolve;
          });
        }
        if (cmd === "install_update") {
          installCalls += 1;
          return new Promise((_, reject) => {
            rejectInstall = reject;
          });
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    });

    await flushMicrotasks();
    await rig.elements.get("primary").click();
    assert.equal(rig.elements.get("primary").disabled, true);
    await rig.elements.get("primary").click();
    assert.equal(installCalls, 1);

    const pollDone = rig.flushTimers();
    assert.equal(statusCalls, 2);

    rejectInstall(new Error("download aborted"));
    await flushMicrotasks();
    assert.equal(rig.elements.get("headline").textContent, "새 판을 설치하지 못했습니다");
    assert.equal(rig.scheduled.size, 0);

    resolveStalePoll({ state: "downloading", received: 512, total: 1024 });
    await pollDone;
    await flushMicrotasks();
    assert.equal(rig.elements.get("headline").textContent, "새 판을 설치하지 못했습니다");
    assert.equal(rig.scheduled.size, 0);
  });

  test("L5·L6: downloading 중 pagehide와 설치 중 dismiss가 활성 타이머를 끄고, 오류 재시도 연타도 중복 폴링을 막는다", async () => {
    const downloadingRig = runScript("update.js", {
      ids: ["headline", "detail", "notes", "progress", "primary", "secondary"],
      invoke: async (cmd) => {
        if (cmd === "update_status") return { state: "downloading", received: 512, total: 1024 };
        if (cmd === "dismiss_update_notice") return undefined;
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    });
    await flushMicrotasks();
    assert.equal(downloadingRig.scheduled.size, 1);
    downloadingRig.dispatchWindow("pagehide");
    assert.equal(downloadingRig.scheduled.size, 0);

    let rejectInstall;
    const dismissRig = runScript("update.js", {
      ids: ["headline", "detail", "notes", "progress", "primary", "secondary"],
      invoke: (cmd) => {
        if (cmd === "update_status") return Promise.resolve({ state: "available", version: "2.0.0", notes: "" });
        if (cmd === "install_update") {
          return new Promise((_, reject) => {
            rejectInstall = reject;
          });
        }
        if (cmd === "dismiss_update_notice") return Promise.resolve(undefined);
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    });
    await flushMicrotasks();
    await dismissRig.elements.get("primary").click();
    assert.equal(dismissRig.scheduled.size, 1);
    await dismissRig.elements.get("secondary").click();
    assert.equal(dismissRig.scheduled.size, 0);
    rejectInstall(new Error("canceled after dismiss"));
    await flushMicrotasks();
    assert.equal(dismissRig.elements.get("headline").textContent, "새 판 2.0.0이 나왔습니다");

    let statusCalls = 0;
    let releaseRetryPoll;
    const retryRig = runScript("update.js", {
      ids: ["headline", "detail", "notes", "progress", "primary", "secondary"],
      invoke: (cmd) => {
        if (cmd === "update_status") {
          statusCalls += 1;
          if (statusCalls === 1) return Promise.reject(new Error("ipc down"));
          return new Promise((resolve) => {
            releaseRetryPoll = resolve;
          });
        }
        if (cmd === "dismiss_update_notice") return Promise.resolve(undefined);
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    });
    await flushMicrotasks();
    assert.equal(retryRig.elements.get("headline").textContent, "업데이트 상태를 읽지 못했습니다");
    await retryRig.elements.get("primary").click();
    await retryRig.elements.get("primary").click();
    assert.equal(statusCalls, 2);
    releaseRetryPoll({ state: "downloading", received: 100, total: 1000 });
    await flushMicrotasks();
    assert.equal(retryRig.scheduled.size, 1);
  });
});
