import "./vault.css";
import { connectKeys, sealLease, parseConfig, sessionAccount, type VaultConfig } from "./connect";
import { BROKER_GUIDE } from "../lib/brokerGuides";
import { checkKeyPairShape, defaultVaultKeyLabel, KEY_TRIMMED_NOTICE, type KeyShapeIssue, trimKeyInput } from "../lib/keyShape";
import { BROKERS_IN_ORDER, isBroker, takesKeyField } from "./brokerKeys";
import type { EngineClient } from "./engine/client";
import { StoreOrderJournal, StoreOrderSwitch } from "./engine/journal";
import { engineKeySet, setEngineKeyDisabled } from "./engine/keys";
import { OrderDesk, PortAudit } from "./engine/orders";
import { checkPublicIp } from "./engine/publicIp";
import { QueryDesk } from "./engine/queries";
import { startPageEngine } from "./engine/page";
import { ENGINE_VERSION, parseCommand, type VaultBroker, type VaultFailure, type VaultReply, type VaultStatus, type VaultViewMode } from "./protocol";
import { HTS_ID_MAX, type StoredKey, validAccountNo, validHtsId, VaultStore } from "./store";
import { openKeys, passwordProblem, sealKeys, suggestPassphrase } from "./sync";

const LABEL_MAX = 20;
const MAX_KEYS = 10;

type PasswordResult = { readonly kind: "value"; readonly password: string } | { readonly kind: "cancelled" } | { readonly kind: "reset" };

const CONNECT_FAIL_NOTE: Partial<Record<VaultFailure, string>> = {
  key_in_use: "이 키는 다른 곳에서 쓰고 있습니다.",
  account_mismatch: "로그인한 계정과 다른 계정으로 온 요청이라 키를 보내지 않았습니다.",
  ip_not_registered: "증권사가 이 IP를 거절했습니다.",
  key_rejected: "증권사가 앱키·시크릿을 받지 않았습니다.",
  broker_unavailable: "증권사가 지금 응답하지 않습니다.",
  busy: "다른 탭에서 연결하고 있습니다.",
  cell_full: "지금 연결 자리가 없습니다.",
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

async function loadConfig(): Promise<VaultConfig | null> {
  try {
    const response = await fetch("./vault-config.json", { credentials: "omit", cache: "no-store" });
    return response.ok ? parseConfig(await response.json()) : null;
  } catch {
    return null;
  }
}

class Vault {
  private connected = false;
  private brokers: VaultBroker[] = [];
  private keyCount = 0;
  private viewMode: VaultViewMode = "list";
  private keysBroker: VaultBroker = BROKERS_IN_ORDER[0]!;
  private syncBrokerFields: () => void = () => undefined;
  private readonly heading = element("h1", {}, "증권사 키 금고");
  private readonly lead = element("p", { className: "vault-lead" }, "키는 이 금고에만 저장되고, 게이트웨이로 갈 때는 봉투로 암호화됩니다. 앱 화면은 키를 읽을 수 없습니다.");
  private readonly list = element("ul", { className: "vault-keys" });
  private readonly formWrap = element("div", { className: "vault-form-wrap" });
  private readonly note = element("p", { className: "vault-note", role: "status" });
  private readonly prompt = element("section", { className: "vault-sync", hidden: true });
  private cancelPrompt: (() => void) | null = null;
  private engineClient: EngineClient | null = null;
  private engineReady = false;
  private orderDesk: OrderDesk | null = null;
  private queryDesk: QueryDesk | null = null;
  private portAudit: PortAudit | null = null;

  constructor(
    private readonly config: VaultConfig,
    private readonly store: VaultStore,
    private readonly root: HTMLElement,
    private readonly manageMode = false,
  ) {}

  async start(): Promise<void> {
    this.render();
    this.setView("list");
    await this.refresh();
    window.addEventListener("message", (event) => void this.onMessage(event));
    window.addEventListener("pagehide", () => this.engineClient?.bye());
    this.reply({ type: "ready", status: this.status() });
  }

  private setView(view: VaultViewMode, broker?: VaultBroker): void {
    this.cancelPrompt?.();
    this.viewMode = view;
    if (broker) this.keysBroker = broker;
    this.syncBrokerFields();
    this.root.dataset.view = view;
    const isList = view === "list";
    const isSync = view === "sync";
    this.heading.hidden = this.manageMode || !isList;
    this.lead.hidden = this.manageMode || !isList;
    this.formWrap.hidden = this.manageMode || isSync;
    this.updateListVisibility();
  }

  private updateListVisibility(): void {
    this.list.hidden = this.viewMode === "sync" || this.keyCount === 0;
  }

  private status(): VaultStatus {
    return { keys: this.keyCount, brokers: [...this.brokers], connected: this.connected };
  }

  private reply(message: VaultReply): void {
    window.parent.postMessage(message, this.config.appOrigin);
  }

  private engine(): EngineClient {
    this.engineClient ??= startPageEngine(this.config.kiwoomRestUrl, this.config.kiwoomWsUrl, {
      ready: () => {
        this.engineReady = true;
        this.reply({ type: "engine_ready", version: ENGINE_VERSION });
        void this.orders().ready();
      },
      unavailable: (reason) => {
        this.engineReady = false;
        this.reply({ type: "engine_unavailable", reason });
      },
      event: (event) => this.reply({ type: "engine_event", event }),
      market: (data) => this.reply({ type: "engine_market", data }),
      orderEvent: (event) => {
        if (!this.queries().onEvent(event)) void this.orders().onEvent(event);
      },
    });
    return this.engineClient;
  }

  private queries(): QueryDesk {
    this.queryDesk ??= new QueryDesk({
      engineReady: () => this.engineReady,
      send: (command) => this.engineClient?.order(command),
      reply: (message) => this.reply(message),
      salt: () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32,
    });
    return this.queryDesk;
  }

  private orders(): OrderDesk {
    if (this.orderDesk) return this.orderDesk;
    const audit = new PortAudit({
      post: (id, call) => this.reply({ type: "engine_audit", id, call }),
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: (handle) => clearTimeout(handle as number),
    });
    this.portAudit = audit;
    this.orderDesk = new OrderDesk({
      now: () => Date.now(),
      engineReady: () => this.engineReady,
      send: (command) => this.engineClient?.order(command),
      audit,
      journal: new StoreOrderJournal(this.store, () => Date.now()),
      switchStore: new StoreOrderSwitch(this.store),
      reply: (message) => this.reply(message),
      done: (id) => this.reply({ type: "result", id, status: this.status() }),
      fail: (id, code) => this.reply({ type: "failed", id, code, status: this.status() }),
    });
    return this.orderDesk;
  }

  private async syncEngine(): Promise<void> {
    if (!this.engineClient?.isArmed) return;
    const { workerKeys, listing } = await engineKeySet(this.store);
    this.engineClient.syncKeys(workerKeys);
    this.reply({ type: "engine_keys", keys: listing });
  }

  private async onMessage(event: MessageEvent): Promise<void> {
    if (event.origin !== this.config.appOrigin || event.source !== window.parent) return;
    const command = parseCommand(event.data);
    if (!command) return;
    switch (command.type) {
      case "view": {
        this.setView(command.view, command.broker);
        return this.reply({ type: "result", id: command.id, status: this.status() });
      }
      case "connect": {
        const outcome = await connectKeys(this.config, this.store, command.ticket).catch(() => ({ ok: false as const, code: "rejected" as const }));
        if (outcome.ok) {
          this.connected = true;
          this.brokers = outcome.brokers;
          this.note.textContent = "게이트웨이에 연결했습니다.";
          return this.reply({ type: "result", id: command.id, status: this.status() });
        }
        this.note.textContent = CONNECT_FAIL_NOTE[outcome.code] ?? "연결하지 못했습니다.";
        return this.reply({ type: "failed", id: command.id, code: outcome.code, status: this.status() });
      }
      case "lease": {
        const outcome = await sealLease(this.config, this.store, command.ticket, command.expiresAt, command.orderAllowed).catch(() => ({ ok: false as const, code: "rejected" as const }));
        if (outcome.ok) {
          this.note.textContent = "모으기 임대용 키 봉투를 만들었습니다.";
          return this.reply({ type: "leased", id: command.id, envelope: outcome.envelope, expiresAt: command.expiresAt, status: this.status() });
        }
        this.note.textContent = "모으기 임대 봉투를 만들지 못했습니다.";
        return this.reply({ type: "failed", id: command.id, code: outcome.code, status: this.status() });
      }
      case "sync_seal": {
        if ((await this.store.keys()).length === 0) return this.reply({ type: "failed", id: command.id, code: "no_keys", status: this.status() });
        const account = await sessionAccount(this.config, fetch);
        if (account === null) return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        const answer = await this.askPassword("seal", account);
        if (answer.kind !== "value") return this.reply({ type: "failed", id: command.id, code: "cancelled", status: this.status() });
        const keys = await this.store.keys();
        if (keys.length === 0) return this.reply({ type: "failed", id: command.id, code: "no_keys", status: this.status() });
        this.note.textContent = "키 목록을 암호화하는 중입니다.";
        const blob = await sealKeys(keys, answer.password, account, command.version);
        this.note.textContent = "암호문을 만들었습니다. 앱이 서버에 올립니다.";
        return this.reply({ type: "sync_sealed", id: command.id, blob, status: this.status() });
      }
      case "sync_open": {
        const account = await sessionAccount(this.config, fetch);
        if (account === null) return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        const answer = await this.askPassword("open", account);
        if (answer.kind === "reset") {
          this.note.textContent = "서버 저장 초기화를 요청했습니다.";
          return this.reply({ type: "failed", id: command.id, code: "reset_requested", status: this.status() });
        }
        if (answer.kind !== "value") return this.reply({ type: "failed", id: command.id, code: "cancelled", status: this.status() });
        this.note.textContent = "암호문을 푸는 중입니다.";
        const opened = await openKeys(command.blob, answer.password, account);
        if (!opened.ok) {
          this.note.textContent = opened.code === "wrong_password" ? "비밀번호가 맞지 않습니다. 비밀번호를 잊었다면 서버 저장 초기화를 진행하세요." : "이 암호문은 풀 수 없습니다.";
          return this.reply({ type: "failed", id: command.id, code: opened.code, status: this.status() });
        }
        const stored = await this.store.keys();
        const restored = new Set(opened.keys.map((key) => `${key.broker}|${key.appKey}`));
        await this.store.saveKeys([...stored.filter((key) => !restored.has(`${key.broker}|${key.appKey}`)), ...opened.keys].slice(-MAX_KEYS));
        this.connected = false;
        this.brokers = [];
        await this.refresh();
        void this.syncEngine();
        this.note.textContent = `키 ${opened.keys.length}개를 이 기기 금고에 되살렸습니다.`;
        return this.reply({ type: "result", id: command.id, status: this.status() });
      }
      case "disconnect":
        this.connected = false;
        this.brokers = [];
        return this.reply({ type: "result", id: command.id, status: this.status() });
      case "status":
        return this.reply({ type: "result", id: command.id, status: this.status() });
      case "lock":
        this.engineReady = false;
        this.orderDesk?.lock();
        this.queryDesk?.lock();
        this.portAudit?.abandon();
        this.engineClient?.lock();
        return this.reply({ type: "result", id: command.id, status: this.status() });
      case "engine_hello": {
        if (command.version !== ENGINE_VERSION) return this.reply({ type: "engine_unavailable", reason: "version" });
        this.engine().hello(command.claimFirst === true);
        return this.syncEngine();
      }
      case "engine_command": {
        const client = this.engineClient;
        if (!client?.isArmed) return this.reply({ type: "failed", id: command.id, code: "unsupported", status: this.status() });
        if (command.command.type !== "set_key_disabled") return client.command(command.command);
        await setEngineKeyDisabled(this.store, command.command.id, command.command.disabled);
        return this.syncEngine();
      }
      case "engine_order":
        return this.orders().place(command.id, command.order);
      case "engine_order_switch":
        return this.orders().setSwitch(command.id, command.signed);
      case "engine_order_resolve":
        return this.orders().resolve(command.id, command.resolution);
      case "engine_query":
        return this.queries().ask(command.id, command.target, command.query);
      case "public_ip": {
        const ip = await checkPublicIp({ fetch: (url, init) => fetch(url, init), signal: () => AbortSignal.timeout(8_000) });
        return ip ? this.reply({ type: "public_ip", id: command.id, ip }) : this.reply({ type: "failed", id: command.id, code: "ip_check_failed", status: this.status() });
      }
      case "engine_audit_reply":
        return this.portAudit?.answer(command.id, { status: command.status, body: command.body });
      case "unknown":
        return this.reply({ type: "failed", id: command.id, code: "unknown_command", status: this.status() });
    }
  }

  private askPassword(mode: "seal" | "open", account: string): Promise<PasswordResult> {
    this.cancelPrompt?.();
    return new Promise((resolve) => {
      const password = element("input", { type: "password", autocomplete: "new-password", spellcheck: false, ariaLabel: "동기화 비밀번호" });
      const confirm = element("input", { type: "password", autocomplete: "new-password", spellcheck: false, ariaLabel: "동기화 비밀번호 확인" });
      const problem = element("p", { className: "vault-sync-problem", role: "alert" });
      const finish = (result: PasswordResult) => {
        password.value = "";
        confirm.value = "";
        this.prompt.hidden = true;
        this.prompt.replaceChildren();
        this.cancelPrompt = null;
        this.reply({ type: "prompt", open: false });
        resolve(result);
      };
      this.cancelPrompt = () => finish({ kind: "cancelled" });
      const submit = element("button", { type: "submit", className: "vault-btn-primary" }, mode === "seal" ? "암호화해 올리기" : "풀어서 되살리기");
      const cancel = element("button", { type: "button", className: "vault-btn", onclick: () => finish({ kind: "cancelled" }) }, "취소");
      const actions = element("div", { className: "vault-actions" }, submit, cancel);
      const form = element("form", { className: "vault-form" }, element("label", {}, "동기화 비밀번호", password));
      if (mode === "seal") {
        const suggest = element("button", { type: "button", className: "vault-btn", onclick: () => {
          const phrase = suggestPassphrase();
          password.value = phrase;
          confirm.value = phrase;
          password.type = "text";
        } }, "다섯 단어 문장 권하기");
        form.append(element("label", {}, "비밀번호 확인", confirm), suggest);
      }
      form.append(problem, actions);
      if (mode === "open") {
        const forgot = element("button", { type: "button", className: "vault-reset-link", onclick: () => finish({ kind: "reset" }) }, "비밀번호를 잊었어요 → 서버 저장 초기화(재등록)");
        form.append(forgot);
      }
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const value = password.value;
        if (mode === "seal") {
          const reason = passwordProblem(value, account) ?? (value === confirm.value ? null : "두 비밀번호가 다릅니다.");
          if (reason !== null) {
            problem.textContent = reason;
            return;
          }
        }
        finish({ kind: "value", password: value });
      });
      const warnings = mode === "seal"
        ? element(
            "ul",
            { className: "vault-sync-warnings" },
            element("li", {}, "암호화한 키 목록이 서버에 저장됩니다."),
            element("li", {}, "비밀번호를 잊으면 서버에서도 복구할 수 없으며, 금고를 초기화하고 증권사 키를 다시 입력해야 합니다."),
            element("li", {}, "비밀번호가 약하면 서버가 털렸을 때 풀릴 수 있습니다."),
          )
        : element("p", {}, "다른 기기에서 정한 동기화 비밀번호를 넣으세요. 틀려도 서버에는 아무것도 보내지 않습니다.");
      this.prompt.replaceChildren(element("h2", {}, mode === "seal" ? "키 암호화 서버 저장" : "저장된 키 불러오기"), warnings, form);
      this.prompt.hidden = false;
      this.reply({ type: "prompt", open: true });
      password.focus();
    });
  }

  private async refresh(): Promise<void> {
    const keys = await this.store.keys();
    this.keyCount = keys.length;
    this.list.replaceChildren(
      ...keys.map((key, index) =>
        element(
          "li",
          {},
          element("span", { className: "vault-key-label" }, `${BROKER_GUIDE[key.broker].shortName} · ${key.label}`),
          element("span", { className: "vault-key-mask" }, `${key.appKey.slice(0, 4)}••••`),
          element("button", { type: "button", className: "vault-btn", onclick: () => void this.remove(index) }, "삭제"),
        ),
      ),
    );
    this.updateListVisibility();
  }

  private async remove(index: number): Promise<void> {
    const keys = await this.store.keys();
    keys.splice(index, 1);
    await this.store.saveKeys(keys);
    this.connected = false;
    await this.refresh();
    void this.syncEngine();
    this.note.textContent = "키를 지웠습니다. 다시 연결하면 남은 키만 씁니다.";
    this.reply({ type: "changed", reason: "key_removed", status: this.status() });
  }

  private renderShapeHint(container: HTMLElement, issue: KeyShapeIssue | null, trimmed: boolean, applySuggested: (value: string) => void): void {
    const nodes: Node[] = [];
    if (trimmed) {
      const hint = element("span", { className: "vault-shape-hint" }, KEY_TRIMMED_NOTICE);
      hint.dataset.severity = "info";
      nodes.push(hint);
    }
    if (issue) {
      const text = element("span", { className: "vault-shape-hint" }, issue.message);
      text.dataset.severity = issue.severity;
      nodes.push(text);
      const { suggestedValue } = issue;
      if (suggestedValue) {
        nodes.push(element("button", { type: "button", className: "vault-btn vault-btn-sm", onclick: () => applySuggested(suggestedValue) }, "이름표 떼기"));
      }
    }
    container.replaceChildren(...nodes);
  }

  private render(): void {
    if (this.manageMode) {
      this.root.dataset.mode = "manage";
      this.root.replaceChildren(this.list, this.prompt, this.note);
      return;
    }
    const broker = element("select", { name: "broker", ariaLabel: "증권사" }, ...BROKERS_IN_ORDER.map((id) => element("option", { value: id }, BROKER_GUIDE[id].shortName)));
    const brokerNote = element("p", { className: "vault-broker-note" });
    const label = element("input", { name: "label", maxLength: LABEL_MAX, autocomplete: "off", ariaLabel: "키 이름" });
    const appKey = element("input", { name: "appKey", required: true, autocomplete: "off", spellcheck: false, ariaLabel: "앱키" });
    const appSecret = element("input", { name: "appSecret", type: "password", required: true, autocomplete: "off", spellcheck: false, ariaLabel: "시크릿" });
    const htsId = element("input", { name: "htsId", maxLength: HTS_ID_MAX, autocomplete: "off", spellcheck: false, ariaLabel: "HTS ID" });
    const accountNo = element("input", { name: "accountNo", maxLength: 11, autocomplete: "off", spellcheck: false, inputMode: "numeric", ariaLabel: "계좌번호" });

    const appKeyHint = element("div", { className: "vault-hint-row" });
    const appSecretHint = element("div", { className: "vault-hint-row" });
    let appKeyTrimmed = false;
    let appSecretTrimmed = false;

    const updateHints = () => {
      const shape = checkKeyPairShape(appKey.value, appSecret.value);
      this.renderShapeHint(appKeyHint, shape.appKey, appKeyTrimmed, (value) => {
        appKey.value = value;
        appKeyTrimmed = false;
        updateHints();
      });
      this.renderShapeHint(appSecretHint, shape.appSecret, appSecretTrimmed, (value) => {
        appSecret.value = value;
        appSecretTrimmed = false;
        updateHints();
      });
    };

    const pasteInto = (input: HTMLInputElement, setTrimmed: (flag: boolean) => void) => {
      void navigator.clipboard.readText().then(
        (raw) => {
          const result = trimKeyInput(raw);
          input.value = result.value;
          setTrimmed(result.trimmed);
          updateHints();
        },
        () => input.focus(),
      );
    };

    appKey.addEventListener("input", () => {
      appKeyTrimmed = false;
      updateHints();
    });
    appKey.addEventListener("blur", () => {
      const result = trimKeyInput(appKey.value);
      if (result.trimmed) {
        appKey.value = result.value;
        appKeyTrimmed = true;
        updateHints();
      }
    });
    appSecret.addEventListener("input", () => {
      appSecretTrimmed = false;
      updateHints();
    });
    appSecret.addEventListener("blur", () => {
      const result = trimKeyInput(appSecret.value);
      if (result.trimmed) {
        appSecret.value = result.value;
        appSecretTrimmed = true;
        updateHints();
      }
    });

    const pasteAppKey = element("button", { type: "button", className: "vault-btn vault-btn-sm", onclick: () => pasteInto(appKey, (flag) => { appKeyTrimmed = flag; }) }, "붙여넣기");
    const peekSecret = element("button", { type: "button", className: "vault-btn vault-btn-sm" }, "보기");
    peekSecret.addEventListener("click", () => {
      const showing = appSecret.type === "text";
      appSecret.type = showing ? "password" : "text";
      peekSecret.textContent = showing ? "보기" : "숨기기";
    });
    const pasteSecret = element("button", { type: "button", className: "vault-btn vault-btn-sm", onclick: () => pasteInto(appSecret, (flag) => { appSecretTrimmed = flag; }) }, "붙여넣기");

    const brokerField = element("label", { className: "vault-field vault-field-list-only" }, "증권사", broker);
    const labelField = element("label", { className: "vault-field" }, "키 이름", label);
    const appKeyField = element("div", { className: "vault-field" }, element("label", {}, "앱키", element("div", { className: "vault-input-row" }, appKey, pasteAppKey)), appKeyHint);
    const appSecretField = element("div", { className: "vault-field" }, element("label", {}, "시크릿", element("div", { className: "vault-input-row" }, appSecret, peekSecret, pasteSecret)), appSecretHint);
    const htsField = element("label", { className: "vault-field" }, "HTS ID(체결통보용, 선택)", htsId);
    const accountField = element("label", { className: "vault-field" }, "계좌번호(8-2자리)", accountNo);
    const activeBroker = (): VaultBroker => (this.viewMode === "keys" ? this.keysBroker : isBroker(broker.value) ? broker.value : this.keysBroker);
    this.syncBrokerFields = () => {
      const active = activeBroker();
      htsField.hidden = !takesKeyField(active, "hts_id");
      accountField.hidden = !takesKeyField(active, "account_no");
      label.placeholder = `${BROKER_GUIDE[active].keyLabelPrefix} 1 (비우면 자동 지정)`;
      brokerNote.textContent = `${BROKER_GUIDE[active].name} 키를 넣습니다.`;
    };
    broker.addEventListener("change", () => this.syncBrokerFields());

    const form = element(
      "form",
      { className: "vault-form" },
      brokerField,
      brokerNote,
      labelField,
      appKeyField,
      appSecretField,
      htsField,
      accountField,
      element("button", { type: "submit", className: "vault-btn-primary" }, "키 저장"),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const chosen = activeBroker();
      const hts = htsField.hidden ? "" : htsId.value.trim();
      const account = accountField.hidden ? "" : accountNo.value.trim();
      const key: StoredKey = {
        broker: chosen,
        label: label.value.trim(),
        appKey: appKey.value.trim(),
        appSecret: appSecret.value.trim(),
        ...(hts ? { htsId: hts } : {}),
        ...(account ? { accountNo: account } : {}),
      };
      appSecret.value = "";
      appKey.value = "";
      appKeyTrimmed = false;
      appSecretTrimmed = false;
      updateHints();
      void this.add(key).then(() => form.reset());
    });
    this.syncBrokerFields();
    this.formWrap.replaceChildren(form);
    this.root.replaceChildren(this.heading, this.lead, this.list, this.formWrap, this.prompt, this.note);
  }

  private async add(key: StoredKey): Promise<void> {
    const keys = await this.store.keys();
    const label = key.label || defaultVaultKeyLabel(keys.map((stored) => stored.label), key.broker);
    const normalized: StoredKey = { ...key, label };
    if (normalized.label.length > LABEL_MAX || !normalized.appKey || !normalized.appSecret) {
      this.note.textContent = "키 이름(20자 이하), 앱키, 시크릿을 모두 넣어 주세요.";
      return;
    }
    if (!validHtsId(normalized.broker, normalized.htsId ?? "")) {
      this.note.textContent = "HTS ID는 입력 칸이 있는 증권사에만, 영문·숫자 16자 이하로 넣어 주세요.";
      return;
    }
    if (!validAccountNo(normalized.broker, normalized.accountNo ?? "")) {
      this.note.textContent = "계좌번호는 입력 칸이 있는 증권사에만, 숫자 8자리-2자리로 넣어 주세요.";
      return;
    }
    if (keys.length >= MAX_KEYS) {
      this.note.textContent = "키는 10개까지 저장합니다.";
      return;
    }
    const sameBrokerCount = keys.filter((stored) => stored.broker === normalized.broker).length;
    const remaining =
      this.viewMode === "keys" && sameBrokerCount === 1
        ? keys.filter((stored) => stored.broker !== normalized.broker)
        : keys.filter((stored) => !(stored.broker === normalized.broker && stored.appKey === normalized.appKey));
    await this.store.saveKeys([...remaining, normalized]);
    this.connected = false;
    this.brokers = [];
    await this.refresh();
    void this.syncEngine();
    this.note.textContent = "키를 저장했습니다.";
    this.reply({ type: "changed", reason: "key_saved", status: this.status() });
  }
}

function embeddedByApp(config: VaultConfig): boolean {
  if (window.parent === window) return false;
  const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  return !ancestors || (ancestors.length === 1 && ancestors[0] === config.appOrigin);
}

function announceUnavailable(): void {
  if (window.parent === window) return;
  const reply: VaultReply = { type: "unavailable" };
  window.parent.postMessage(reply, "*");
}

async function main(): Promise<void> {
  const root = document.getElementById("vault");
  if (!root) return;
  const config = await loadConfig();
  if (!config) {
    root.textContent = "금고 설정을 읽지 못했습니다.";
    announceUnavailable();
    return;
  }
  if (!embeddedByApp(config)) {
    root.textContent = "금고는 tikk 앱 화면 안에서만 엽니다.";
    announceUnavailable();
    return;
  }
  const manageMode = new URLSearchParams(location.search).get("mode") === "manage";
  await new Vault(config, await VaultStore.open(), root, manageMode).start();
}

void main();
