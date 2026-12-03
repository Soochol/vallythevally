import "./vault.css";
import { connectKeys, sealLease, parseConfig, sessionAccount, type VaultConfig } from "./connect";
import { parseCommand, type VaultBroker, type VaultReply, type VaultStatus } from "./protocol";
import { HTS_ID_MAX, type StoredKey, validAccountNo, validHtsId, VaultStore } from "./store";
import { openKeys, passwordProblem, sealKeys, suggestPassphrase } from "./sync";

const BROKER_LABEL: Record<VaultBroker, string> = { kiwoom: "키움", kis: "한국투자" };
const LABEL_MAX = 20;
const MAX_KEYS = 10;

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
  private readonly list = element("ul", { className: "vault-keys" });
  private readonly note = element("p", { className: "vault-note", role: "status" });
  private readonly prompt = element("section", { className: "vault-sync", hidden: true });
  private cancelPrompt: (() => void) | null = null;

  constructor(
    private readonly config: VaultConfig,
    private readonly store: VaultStore,
    private readonly root: HTMLElement,
  ) {}

  async start(): Promise<void> {
    this.render();
    await this.refresh();
    window.addEventListener("message", (event) => void this.onMessage(event));
    this.reply({ type: "ready", status: this.status() });
  }

  private status(): VaultStatus {
    return { keys: this.keyCount, brokers: [...this.brokers], connected: this.connected };
  }

  private reply(message: VaultReply): void {
    window.parent.postMessage(message, this.config.appOrigin);
  }

  private async onMessage(event: MessageEvent): Promise<void> {
    if (event.origin !== this.config.appOrigin || event.source !== window.parent) return;
    const command = parseCommand(event.data);
    if (!command) return;
    switch (command.type) {
      case "connect": {
        const outcome = await connectKeys(this.config, this.store, command.ticket).catch(() => ({ ok: false as const, code: "rejected" as const }));
        if (outcome.ok) {
          this.connected = true;
          this.brokers = outcome.brokers;
          this.note.textContent = "게이트웨이에 연결했습니다.";
          return this.reply({ type: "result", id: command.id, status: this.status() });
        }
        this.note.textContent = outcome.code === "key_in_use" ? "이 키는 다른 곳에서 쓰고 있습니다." : outcome.code === "account_mismatch" ? "로그인한 계정과 다른 계정으로 온 요청이라 키를 보내지 않았습니다." : "연결하지 못했습니다.";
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
        const password = await this.askPassword("seal", account);
        if (password === null) return this.reply({ type: "failed", id: command.id, code: "cancelled", status: this.status() });
        const keys = await this.store.keys();
        if (keys.length === 0) return this.reply({ type: "failed", id: command.id, code: "no_keys", status: this.status() });
        this.note.textContent = "키 목록을 암호화하는 중입니다.";
        const blob = await sealKeys(keys, password, account, command.version);
        this.note.textContent = "암호문을 만들었습니다. 앱이 서버에 올립니다.";
        return this.reply({ type: "sync_sealed", id: command.id, blob, status: this.status() });
      }
      case "sync_open": {
        const account = await sessionAccount(this.config, fetch);
        if (account === null) return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        const password = await this.askPassword("open", account);
        if (password === null) return this.reply({ type: "failed", id: command.id, code: "cancelled", status: this.status() });
        this.note.textContent = "암호문을 푸는 중입니다.";
        const opened = await openKeys(command.blob, password, account);
        if (!opened.ok) {
          this.note.textContent = opened.code === "wrong_password" ? "비밀번호가 맞지 않습니다." : "이 암호문은 풀 수 없습니다.";
          return this.reply({ type: "failed", id: command.id, code: opened.code, status: this.status() });
        }
        const stored = await this.store.keys();
        const restored = new Set(opened.keys.map((key) => `${key.broker}|${key.appKey}`));
        await this.store.saveKeys([...stored.filter((key) => !restored.has(`${key.broker}|${key.appKey}`)), ...opened.keys].slice(-MAX_KEYS));
        this.connected = false;
        this.brokers = [];
        await this.refresh();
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
        return this.reply({ type: "failed", id: command.id, code: "unsupported", status: this.status() });
      case "unknown":
        return this.reply({ type: "failed", id: command.id, code: "unknown_command", status: this.status() });
    }
  }

  private askPassword(mode: "seal" | "open", account: string): Promise<string | null> {
    this.cancelPrompt?.();
    return new Promise((resolve) => {
      const password = element("input", { type: "password", autocomplete: "new-password", spellcheck: false, ariaLabel: "동기화 비밀번호" });
      const confirm = element("input", { type: "password", autocomplete: "new-password", spellcheck: false, ariaLabel: "동기화 비밀번호 확인" });
      const problem = element("p", { className: "vault-sync-problem", role: "alert" });
      const finish = (value: string | null) => {
        password.value = "";
        confirm.value = "";
        this.prompt.hidden = true;
        this.prompt.replaceChildren();
        this.cancelPrompt = null;
        resolve(value);
      };
      this.cancelPrompt = () => finish(null);
      const submit = element("button", { type: "submit" }, mode === "seal" ? "암호화해 올리기" : "풀어서 되살리기");
      const cancel = element("button", { type: "button", onclick: () => finish(null) }, "취소");
      const form = element("form", { className: "vault-form" }, element("label", {}, "동기화 비밀번호", password));
      if (mode === "seal") {
        const suggest = element("button", { type: "button", onclick: () => {
          const phrase = suggestPassphrase();
          password.value = phrase;
          confirm.value = phrase;
          password.type = "text";
        } }, "다섯 단어 문장 권하기");
        form.append(element("label", {}, "비밀번호 확인", confirm), suggest);
      }
      form.append(problem, submit, cancel);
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
        finish(value);
      });
      const warnings = mode === "seal"
        ? element("ul", { className: "vault-sync-warnings" }, element("li", {}, "암호화한 키 목록이 서버에 저장됩니다."), element("li", {}, "비밀번호를 잊으면 되살릴 수 없습니다."), element("li", {}, "비밀번호가 약하면 서버가 털렸을 때 풀릴 수 있습니다."))
        : element("p", {}, "다른 기기에서 정한 동기화 비밀번호를 넣으세요. 틀려도 서버에는 아무것도 보내지 않습니다.");
      this.prompt.replaceChildren(element("h2", {}, mode === "seal" ? "금고 동기화" : "금고 되살리기"), warnings, form);
      this.prompt.hidden = false;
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
          element("span", { className: "vault-key-label" }, `${BROKER_LABEL[key.broker]} · ${key.label}`),
          element("span", { className: "vault-key-mask" }, `${key.appKey.slice(0, 4)}••••`),
          element("button", { type: "button", onclick: () => void this.remove(index) }, "삭제"),
        ),
      ),
    );
  }

  private async remove(index: number): Promise<void> {
    const keys = await this.store.keys();
    keys.splice(index, 1);
    await this.store.saveKeys(keys);
    this.connected = false;
    await this.refresh();
    this.note.textContent = "키를 지웠습니다. 다시 연결하면 남은 키만 씁니다.";
    this.reply({ type: "changed", reason: "key_removed", status: this.status() });
  }

  private render(): void {
    const broker = element("select", { name: "broker", ariaLabel: "증권사" }, element("option", { value: "kiwoom" }, "키움"), element("option", { value: "kis" }, "한국투자"));
    const label = element("input", { name: "label", maxLength: LABEL_MAX, required: true, autocomplete: "off", ariaLabel: "키 이름" });
    const appKey = element("input", { name: "appKey", required: true, autocomplete: "off", spellcheck: false, ariaLabel: "앱키" });
    const appSecret = element("input", { name: "appSecret", type: "password", required: true, autocomplete: "off", spellcheck: false, ariaLabel: "시크릿" });
    const htsId = element("input", { name: "htsId", maxLength: HTS_ID_MAX, autocomplete: "off", spellcheck: false, ariaLabel: "HTS ID" });
    const accountNo = element("input", { name: "accountNo", maxLength: 11, autocomplete: "off", spellcheck: false, inputMode: "numeric", ariaLabel: "계좌번호" });
    const form = element(
      "form",
      { className: "vault-form" },
      element("label", {}, "증권사", broker),
      element("label", {}, "키 이름", label),
      element("label", {}, "앱키", appKey),
      element("label", {}, "시크릿", appSecret),
      element("label", {}, "HTS ID(한국투자 체결통보용, 선택)", htsId),
      element("label", {}, "계좌번호(한국투자, 8-2자리)", accountNo),
      element("button", { type: "submit" }, "키 저장"),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const chosen = broker.value === "kis" ? "kis" : "kiwoom";
      const hts = htsId.value.trim();
      const account = accountNo.value.trim();
      const key: StoredKey = { broker: chosen, label: label.value.trim(), appKey: appKey.value.trim(), appSecret: appSecret.value.trim(), ...(hts ? { htsId: hts } : {}), ...(account ? { accountNo: account } : {}) };
      appSecret.value = "";
      appKey.value = "";
      void this.add(key).then(() => form.reset());
    });
    this.root.replaceChildren(element("h1", {}, "증권사 키 금고"), element("p", { className: "vault-lead" }, "키는 이 금고에만 저장되고, 게이트웨이로 갈 때는 봉투로 암호화됩니다. 앱 화면은 키를 읽을 수 없습니다."), this.list, form, this.prompt, this.note);
  }

  private async add(key: StoredKey): Promise<void> {
    if (!key.label || key.label.length > LABEL_MAX || !key.appKey || !key.appSecret) {
      this.note.textContent = "키 이름(20자 이하), 앱키, 시크릿을 모두 넣어 주세요.";
      return;
    }
    if (!validHtsId(key.broker, key.htsId ?? "")) {
      this.note.textContent = "HTS ID는 한국투자 키에만, 영문·숫자 16자 이하로 넣어 주세요.";
      return;
    }
    if (!validAccountNo(key.broker, key.accountNo ?? "")) {
      this.note.textContent = "계좌번호는 한국투자 키에만, 숫자 8자리-2자리로 넣어 주세요.";
      return;
    }
    const keys = await this.store.keys();
    if (keys.length >= MAX_KEYS) {
      this.note.textContent = "키는 10개까지 저장합니다.";
      return;
    }
    await this.store.saveKeys([...keys.filter((stored) => !(stored.broker === key.broker && stored.appKey === key.appKey)), key]);
    await this.refresh();
    this.note.textContent = "키를 저장했습니다.";
  }
}

function embeddedByApp(config: VaultConfig): boolean {
  if (window.parent === window) return false;
  const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  return !ancestors || (ancestors.length === 1 && ancestors[0] === config.appOrigin);
}

async function main(): Promise<void> {
  const root = document.getElementById("vault");
  if (!root) return;
  const config = await loadConfig();
  if (!config) {
    root.textContent = "금고 설정을 읽지 못했습니다.";
    return;
  }
  if (!embeddedByApp(config)) {
    root.textContent = "금고는 tikk 앱 화면 안에서만 엽니다.";
    return;
  }
  await new Vault(config, await VaultStore.open(), root).start();
}

void main();
