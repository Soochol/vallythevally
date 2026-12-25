import "./vault.css";
import { parseConfig, sessionAccount, type VaultAccountId, type VaultConfig } from "./config";
import { BROKER_NAMES } from "../lib/brokerNames";
import { checkKeyPairShape, defaultVaultKeyLabel, KEY_TRIMMED_NOTICE, type KeyShapeIssue, trimKeyInput } from "../lib/keyShape";
import { BROKERS_IN_ORDER, isBroker, takesKeyField } from "./brokerKeys";
import type { EngineClient } from "./engine/client";
import { parseVaultBroadcast, VAULT_CHANGED_CHANNEL, type VaultBroadcastMessage } from "./engine/keys";
import { kisBridgeProbeUrl } from "./engine/kisBridge";
import type { ShellBridges } from "./engine/shellBridges";
import { tossBridgeProbeUrl } from "./engine/tossBridge";
import { checkPublicIp } from "./engine/publicIp";
import { startPageEngine } from "./engine/page";
import { ENGINE_VERSION, parseCommand, VAULT_MAX_HEIGHT_PX, type DirectVaultCommand, type VaultBroker, type VaultReply, type VaultStatus, type VaultTheme, type VaultViewMode } from "./protocol";
import { type AccountVaultStore, type DisabledKeyUpdate, HTS_ID_MAX, keyFingerprint, type StoredKey, validAccountNo, validHtsId, VaultStore } from "./store";
import { openKeys, sealKeys } from "./sync";
import { toBase64url } from "./bytes";

const PASTE_BLOCKED_NOTICE = "붙여넣기가 막혀 있습니다. 칸을 누르고 Ctrl+V(⌘V)로 붙여 넣으세요.";
const LABEL_MAX = 20;
const MAX_KEYS = 10;

const KEY_NOT_FOUND = "키를 찾을 수 없습니다.";
const KEY_SAVE_REQUIRES_SESSION = "로그인 상태를 확인할 수 없어 키를 저장할 수 없습니다.";
const KEY_SAVE_FAILED = "키를 저장하지 못했습니다. 브라우저 저장 공간이나 저장소 권한을 확인한 뒤 다시 시도해 주세요.";
const KEY_REMOVE_FAILED = "키를 삭제하지 못했습니다. 브라우저 저장 공간이나 저장소 권한을 확인한 뒤 다시 시도해 주세요.";
const KEY_READ_FAILED = "키를 불러오지 못했습니다. 브라우저 저장 공간이나 저장소 권한을 확인한 뒤 다시 시도해 주세요.";
const STORE_OPEN_FAILED = "금고 저장소를 열지 못했습니다. 브라우저 저장 공간이나 저장소 권한을 확인한 뒤 다시 시도해 주세요.";
const KEY_SEAL_FAILED = "키를 암호화하지 못했습니다. 잠시 뒤 다시 시도해 주세요.";
const KEY_OPEN_FAILED = "암호문을 풀지 못했습니다. 잠시 뒤 다시 시도해 주세요.";

type FormIntent = "append" | "replace" | null;

type VaultScreen = VaultViewMode | "add" | "key";

interface KeyRow {
  readonly id: string;
  readonly broker: VaultBroker;
  readonly label: string;
  readonly mask: string;
  readonly htsId: string;
  readonly accountNo: string;
}

const keyIdOf = async (key: Pick<StoredKey, "broker" | "appKey">): Promise<string> => toBase64url(await keyFingerprint(key));

function keyProblem(key: StoredKey): string | null {
  if (key.label.length > LABEL_MAX || !key.appKey || !key.appSecret) return "키 이름(20자 이하), 앱키, 시크릿을 모두 넣어 주세요.";
  if (!validHtsId(key.broker, key.htsId ?? "")) return "HTS ID는 입력 칸이 있는 증권사에만, 영문·숫자 16자 이하로 넣어 주세요.";
  if (!validAccountNo(key.broker, key.accountNo ?? "")) return "계좌번호는 입력 칸이 있는 증권사에만, 숫자 8자리-2자리로 넣어 주세요.";
  return null;
}

type PasswordRules = typeof import("./syncPassword");

const loadPasswordRules = (): Promise<PasswordRules | null> => import("./syncPassword").catch(() => null);

type PasswordResult = { readonly kind: "value"; readonly password: string } | { readonly kind: "cancelled" } | { readonly kind: "reset" };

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

export class Vault {
  private keyCount = 0;
  private storedBrokers: VaultBroker[] = [];
  private activeAccount: VaultAccountId | null = null;
  private accountResolved = false;
  private formIntent: FormIntent = null;
  private uiRevision = 0;
  private accountSwitchRevision = 0;
  private viewMode: VaultScreen = "list";
  private keyId: string | null = null;
  private keyRows: readonly KeyRow[] = [];
  private shownAccount: VaultAccountId | null = null;
  private lastHeight = 0;
  private heightObserver: ResizeObserver | null = null;
  private listSignature: string | null = null;
  private refreshQueue: Promise<void> = Promise.resolve();
  private keysBroker: VaultBroker = BROKERS_IN_ORDER[0]!;
  private syncBrokerFields: () => void = () => undefined;
  private clearFormHints: () => void = () => undefined;
  private readonly heading = element("h1", {}, "증권사 키 금고");
  private readonly lead = element("p", { className: "vault-lead" }, "키는 이 금고에만 저장됩니다. 앱 화면은 키를 읽을 수 없습니다.");
  private readonly list = element("ul", { className: "vault-keys" });
  private readonly formWrap = element("div", { className: "vault-form-wrap" });
  private form: HTMLFormElement | null = null;
  private readonly cancelReplace = element("button", { type: "button", className: "vault-btn", onclick: () => this.closeForm() }, "취소");
  private readonly addMore = element("button", { type: "button", className: "vault-btn", onclick: () => this.openForm("append") }, "키 하나 더 추가");
  private readonly replaceKey = element("button", { type: "button", className: "vault-btn", onclick: () => this.openForm("replace") }, "키 교체");
  private readonly savedActions = element("div", { className: "vault-actions", hidden: true }, this.addMore, this.replaceKey);
  private readonly note = element("p", { className: "vault-note", role: "status" });
  private readonly prompt = element("section", { className: "vault-sync", hidden: true });
  private cancelPrompt: (() => void) | null = null;
  private engineClient: EngineClient | null = null;
  private bridges: ShellBridges | undefined;
  private bridgeProbe: Promise<void> | null = null;
  private readonly vaultChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel(VAULT_CHANGED_CHANNEL) : null;

  constructor(
    private readonly config: VaultConfig,
    private readonly store: VaultStore,
    private readonly root: HTMLElement,
    private readonly manageMode = false,
    private readonly resolveAccount: () => Promise<VaultAccountId | null> = () => sessionAccount(this.config, fetch),
  ) {}

  async start(): Promise<void> {
    this.render();
    this.setView("list");
    let initialFailed = false;
    const initial = this.refresh().catch(() => {
      initialFailed = true;
      this.note.textContent = KEY_READ_FAILED;
    });
    const onMessage = (event: MessageEvent) => {
      void initial.then(() => {
        if (!initialFailed) return this.onMessage(event);
      });
    };
    window.addEventListener("message", onMessage);
    await initial;
    if (initialFailed) {
      window.removeEventListener("message", onMessage);
      this.formWrap.hidden = true;
      this.vaultChannel?.close();
      this.reply({ type: "unavailable" });
      return;
    }
    if (this.vaultChannel) {
      this.vaultChannel.onmessage = (event) => {
        const signal = parseVaultBroadcast(event.data);
        if (signal === null || signal.type === "lock") return;
        if (signal.type === "account") {
          void this.refresh(false).catch(() => {});
          return;
        }
        void this.refresh(false)
          .then(() => {
            if (this.activeAccount === signal.account) {
              this.reply({ type: "changed", reason: signal.reason, status: this.status(), elsewhere: true });
            }
          })
          .catch(() => {});
      };
    }
    window.addEventListener("pagehide", () => {
      this.engineClient?.bye();
      this.vaultChannel?.close();
    });
    this.root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) this.reply({ type: "escape" });
    });
    this.watchHeight();
    this.reply({ type: "ready", status: this.status() });
  }

  private watchHeight(): void {
    if (typeof ResizeObserver !== "function") return;
    this.heightObserver = new ResizeObserver(() => this.reportHeight());
    this.heightObserver.observe(this.root);
  }

  private reportHeight(): void {
    const px = Math.min(Math.ceil(this.root.getBoundingClientRect().height), VAULT_MAX_HEIGHT_PX);
    if (px === 0 || px === this.lastHeight) return;
    this.lastHeight = px;
    this.reply({ type: "height", px });
  }

  private setTheme(theme: VaultTheme): void {
    document.documentElement.dataset.theme = theme;
  }

  private get formRevision(): number {
    return this.uiRevision + this.accountSwitchRevision;
  }

  private setView(view: VaultScreen, broker?: VaultBroker, keyId: string | null = null): void {
    this.cancelPrompt?.();
    this.uiRevision += 1;
    this.viewMode = view;
    this.keyId = keyId;
    if (broker) this.keysBroker = broker;
    this.formIntent = null;
    if (view === "add") {
      this.form?.reset();
      this.note.textContent = "";
      this.clearFormHints();
    }
    this.syncBrokerFields();
    this.root.dataset.view = view;
    const isList = view === "list";
    this.heading.hidden = this.manageMode || !isList;
    this.lead.hidden = this.manageMode || !isList;
    this.formWrap.hidden = this.manageMode || view === "sync";
    this.listSignature = null;
    this.renderList();
    this.updateFormFold();
  }

  private sameBrokerStored(): number {
    return this.storedBrokers.filter((broker) => broker === this.keysBroker).length;
  }

  private keyRow(): KeyRow | undefined {
    return this.keyRows.find((row) => row.id === this.keyId);
  }

  private updateFormFold(): void {
    if (!this.form) return;
    const stored = this.sameBrokerStored();
    const single = this.viewMode === "key";
    const folded = this.viewMode === "keys" && stored > 0 && this.formIntent === null;
    this.form.hidden = single ? this.formIntent !== "replace" || this.keyRow() === undefined : folded;
    this.savedActions.hidden = single || !folded;
    this.replaceKey.hidden = stored !== 1;
    this.cancelReplace.hidden = !single;
  }

  private openForm(intent: FormIntent): void {
    this.uiRevision += 1;
    this.formIntent = intent;
    this.note.textContent = "";
    const row = this.viewMode === "key" ? this.keyRow() : undefined;
    if (row) {
      this.keysBroker = row.broker;
      this.form?.reset();
      this.setField("htsId", row.htsId);
      this.setField("accountNo", row.accountNo);
    }
    this.syncBrokerFields();
    this.updateFormFold();
    this.form?.querySelector<HTMLInputElement>('input[name="appKey"]')?.focus();
  }

  private closeForm(): void {
    this.uiRevision += 1;
    this.formIntent = null;
    this.form?.reset();
    this.updateFormFold();
  }

  private setField(name: string, value: string): void {
    const input = this.form?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (input) input.value = value;
  }

  private updateListVisibility(): void {
    const hidden = this.viewMode === "sync" || this.viewMode === "add" || (this.viewMode !== "key" && this.keyCount === 0);
    this.list.hidden = hidden;
  }

  private status(): VaultStatus {
    return { keys: this.keyCount, brokers: [], connected: false };
  }

  private reply(message: VaultReply, transfer?: Transferable[]): void {
    if (message.type !== "height") {
      this.reportHeight();
      this.heightObserver?.unobserve(this.root);
      this.heightObserver?.observe(this.root);
    }
    window.parent.postMessage(message, this.config.appOrigin, transfer);
  }

  private engine(): EngineClient {
    this.engineClient ??= startPageEngine(this.config.kiwoomRestUrl, this.config.kiwoomWsUrl, this.config.auditUrl ?? this.config.appOrigin, {
      handOff: (port) => this.reply({ type: "engine_port", version: ENGINE_VERSION }, [port]),
      unavailable: (reason) => this.reply({ type: "engine_unavailable", reason }),
    });
    return this.engineClient;
  }

  private postVaultBroadcast(message: VaultBroadcastMessage): void {
    this.vaultChannel?.postMessage(message);
  }

  private async resolveActiveAccount(broadcast = true): Promise<VaultAccountId | null> {
    const account = await this.resolveAccount();
    const shouldBroadcast = broadcast && (!this.accountResolved || account !== this.activeAccount || account === null);
    this.accountResolved = true;
    this.activeAccount = account;
    if (shouldBroadcast) this.postVaultBroadcast({ type: "account", account });
    return account;
  }

  private clearRenderedKeys(): void {
    this.keyCount = 0;
    this.storedBrokers = [];
    this.keyRows = [];
    this.shownAccount = null;
    this.uiRevision += 1;
    this.listSignature = null;
    this.list.replaceChildren();
    this.updateListVisibility();
    this.formIntent = null;
    this.syncBrokerFields();
    this.updateFormFold();
  }

  private async resolveAccountOrClear(sameScreen: () => boolean, signedOutNote: string): Promise<VaultAccountId | null> {
    const account = await this.resolveActiveAccount();
    if (account !== null) return account;
    const showNote = sameScreen();
    this.clearRenderedKeys();
    if (showNote) this.note.textContent = signedOutNote;
    return null;
  }

  private async onMessage(event: MessageEvent): Promise<void> {
    if (event.origin !== this.config.appOrigin || event.source !== window.parent) return;
    const command = parseCommand(event.data);
    if (!command) return;
    return this.handleCommon(command);
  }

  private async handleCommon(command: DirectVaultCommand | { readonly type: "unknown"; readonly id: number }): Promise<void> {
    switch (command.type) {
      case "view": {
        if (command.theme) this.setTheme(command.theme);
        const broker = "broker" in command ? command.broker : undefined;
        const keyId = "key" in command ? command.key : null;
        if (command.view !== this.viewMode || keyId !== this.keyId || (broker !== undefined && broker !== this.keysBroker)) this.setView(command.view, broker, keyId);
        return this.reply({ type: "result", id: command.id, status: this.status() });
      }
      case "sync_seal": {
        const account = await this.resolveActiveAccount();
        if (account === null) {
          this.clearRenderedKeys();
          return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        }
        let scoped: AccountVaultStore;
        let initialKeys: StoredKey[];
        try {
          scoped = await this.store.forAccount(account);
          initialKeys = await scoped.keys();
        } catch {
          this.note.textContent = KEY_READ_FAILED;
          return this.reply({ type: "failed", id: command.id, code: "storage_failed", status: this.status() });
        }
        if (initialKeys.length === 0) return this.reply({ type: "failed", id: command.id, code: "no_keys", status: this.status() });
        const rules = await loadPasswordRules();
        if (rules === null) {
          this.note.textContent = KEY_SEAL_FAILED;
          return this.reply({ type: "failed", id: command.id, code: "seal_failed", status: this.status() });
        }
        const answer = await this.askPassword("seal", account, rules);
        if (answer.kind !== "value") return this.reply({ type: "failed", id: command.id, code: "cancelled", status: this.status() });
        const current = await this.resolveActiveAccount();
        if (current === null) {
          this.clearRenderedKeys();
          return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        }
        if (current !== account) return this.reply({ type: "failed", id: command.id, code: "account_mismatch", status: this.status() });
        let keys: StoredKey[];
        try {
          keys = await scoped.keys();
        } catch {
          this.note.textContent = KEY_READ_FAILED;
          return this.reply({ type: "failed", id: command.id, code: "storage_failed", status: this.status() });
        }
        if (keys.length === 0) return this.reply({ type: "failed", id: command.id, code: "no_keys", status: this.status() });
        this.note.textContent = "키 목록을 암호화하는 중입니다.";
        let blob: Awaited<ReturnType<typeof sealKeys>>;
        try {
          blob = await sealKeys(keys, answer.password, account, command.version);
        } catch {
          this.note.textContent = KEY_SEAL_FAILED;
          return this.reply({ type: "failed", id: command.id, code: "seal_failed", status: this.status() });
        }
        this.note.textContent = "암호문을 만들었습니다. 앱이 서버에 올립니다.";
        return this.reply({ type: "sync_sealed", id: command.id, blob, status: this.status() });
      }
      case "sync_open": {
        const account = await this.resolveActiveAccount();
        if (account === null) {
          this.clearRenderedKeys();
          return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        }
        const rules = await loadPasswordRules();
        if (rules === null) {
          this.note.textContent = KEY_OPEN_FAILED;
          return this.reply({ type: "failed", id: command.id, code: "open_failed", status: this.status() });
        }
        const answer = await this.askPassword("open", account, rules);
        if (answer.kind === "reset") {
          this.note.textContent = "서버 저장 초기화를 요청했습니다.";
          return this.reply({ type: "failed", id: command.id, code: "reset_requested", status: this.status() });
        }
        if (answer.kind !== "value") return this.reply({ type: "failed", id: command.id, code: "cancelled", status: this.status() });
        const current = await this.resolveActiveAccount();
        if (current === null) {
          this.clearRenderedKeys();
          return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        }
        if (current !== account) return this.reply({ type: "failed", id: command.id, code: "account_mismatch", status: this.status() });
        this.note.textContent = "암호문을 푸는 중입니다.";
        const opened = await openKeys(command.blob, answer.password, account);
        if (!opened.ok) {
          this.note.textContent =
            opened.code === "wrong_password"
              ? "비밀번호가 맞지 않습니다. 비밀번호를 잊었다면 서버 저장 초기화를 진행하세요."
              : opened.code === "open_failed"
                ? KEY_OPEN_FAILED
                : "이 암호문은 풀 수 없습니다.";
          return this.reply({ type: "failed", id: command.id, code: opened.code, status: this.status() });
        }
        const restored = new Set(opened.keys.map((key) => `${key.broker}|${key.appKey}`));
        try {
          const scoped = await this.store.forAccount(account);
          const stored = await scoped.keys();
          await scoped.saveKeys([...stored.filter((key) => !restored.has(`${key.broker}|${key.appKey}`)), ...opened.keys].slice(-MAX_KEYS));
        } catch {
          this.note.textContent = KEY_SAVE_FAILED;
          return this.reply({ type: "failed", id: command.id, code: "storage_failed", status: this.status() });
        }
        await this.refresh().catch(() => {});
        this.postVaultBroadcast({ type: "changed", reason: "key_saved", account });
        this.note.textContent = `키 ${opened.keys.length}개를 이 기기 금고에 되살렸습니다.`;
        return this.reply({ type: "result", id: command.id, status: this.status(), strongPassword: rules.passwordProblem(answer.password, account) === null });
      }
      case "disconnect":
        return this.reply({ type: "result", id: command.id, status: this.status() });
      case "status":
        return this.reply({ type: "result", id: command.id, status: this.status() });
      case "lock":
        this.engineClient?.lock();
        this.postVaultBroadcast({ type: "lock" });
        return this.reply({ type: "result", id: command.id, status: this.status() });
      case "shell_bridge": {
        const kis = { port: command.port, ticket: command.ticket };
        const toss = command.tossPort !== undefined && command.tossTicket !== undefined ? { port: command.tossPort, ticket: command.tossTicket } : null;
        const bridges: ShellBridges = { kis, toss };
        this.bridges = bridges;
        const probeUrl = (url: string) =>
          fetch(url, {
            method: "OPTIONS",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            signal: AbortSignal.timeout(2_000),
          })
            .then(() => undefined)
            .catch(() => undefined);
        const probes = [probeUrl(kisBridgeProbeUrl(kis))];
        if (toss !== null && toss.port !== kis.port) {
          probes.push(probeUrl(tossBridgeProbeUrl(toss)));
        }
        const probe = Promise.all(probes).then(() => undefined);
        this.bridgeProbe = probe;
        await probe;
        if (this.bridgeProbe === probe) this.bridgeProbe = null;
        this.engineClient?.setBridges(bridges);
        return this.reply({ type: "result", id: command.id, status: this.status() });
      }
      case "engine_hello": {
        if (command.version !== ENGINE_VERSION) return this.reply({ type: "engine_unavailable", reason: "version" });
        const account = await this.resolveActiveAccount();
        if (account === null) {
          this.clearRenderedKeys();
          this.engineClient?.lock();
          this.postVaultBroadcast({ type: "lock" });
          return this.reply({ type: "engine_unavailable", reason: "session_unavailable" });
        }
        if (this.bridgeProbe !== null) await this.bridgeProbe;
        this.engine().hello(account, { claimFirst: command.claimFirst === true, measure: command.measure === true, place: command.place, bridges: this.bridges });
        return;
      }
      case "public_ip": {
        const ip = await checkPublicIp({ fetch: (url, init) => fetch(url, init), signal: () => AbortSignal.timeout(8_000) });
        return ip ? this.reply({ type: "public_ip", id: command.id, ip }) : this.reply({ type: "failed", id: command.id, code: "ip_check_failed", status: this.status() });
      }
      case "clear_keys": {
        const account = await this.resolveActiveAccount();
        if (account === null) {
          this.clearRenderedKeys();
          return this.reply({ type: "failed", id: command.id, code: "not_signed_in", status: this.status() });
        }
        try {
          const scoped = await this.store.forAccount(account);
          await scoped.clearKeys();
        } catch {
          return this.reply({ type: "failed", id: command.id, code: "storage_failed", status: this.status() });
        }
        await this.refresh().catch(() => {
          if (this.shownAccount === account) this.clearRenderedKeys();
        });
        this.engineClient?.lock();
        this.postVaultBroadcast({ type: "lock" });
        this.postVaultBroadcast({ type: "changed", reason: "key_removed", account });
        return this.reply({ type: "result", id: command.id, status: this.status() });
      }
      case "unknown":
        return this.reply({ type: "failed", id: command.id, code: "unknown_command", status: this.status() });
    }
  }

  private askPassword(mode: "seal" | "open", account: string, rules: PasswordRules): Promise<PasswordResult> {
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
          const phrase = rules.suggestPassphrase();
          password.value = phrase;
          confirm.value = phrase;
          problem.textContent = "";
          suggested.textContent = `${phrase} · 비밀번호 관리자에 저장하거나 적어 두세요.`;
        } }, "추천 비밀번호 넣기");
        const suggested = element("p", { className: "vault-sync-suggested", role: "status" });
        for (const input of [password, confirm]) input.addEventListener("input", () => { suggested.textContent = ""; });
        form.append(element("label", {}, "비밀번호 확인", confirm), suggest, suggested);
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
          const reason = rules.passwordProblem(value, account) ?? (value === confirm.value ? null : "두 비밀번호가 다릅니다.");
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
          )
        : element("p", {}, "다른 기기에서 정한 동기화 비밀번호를 넣으세요. 틀려도 서버에는 아무것도 보내지 않습니다.");
      this.prompt.replaceChildren(element("h2", {}, mode === "seal" ? "키 암호화 서버 저장" : "저장된 키 불러오기"), warnings, form);
      this.prompt.hidden = false;
      this.reply({ type: "prompt", open: true });
      password.focus();
    });
  }

  private refresh(broadcast = true): Promise<void> {
    const next = this.refreshQueue.then(async () => {
      const account = await this.resolveActiveAccount(broadcast);
      if (account === null) {
        this.clearRenderedKeys();
        return;
      }
      const scoped = await this.store.forAccount(account);
      const keys = await scoped.keys();
      const ids = await Promise.all(keys.map(keyIdOf));
      const accountSwitched = this.shownAccount !== null && account !== this.shownAccount;
      this.keyCount = keys.length;
      this.storedBrokers = keys.map((key) => key.broker);
      this.shownAccount = account;
      this.keyRows = keys.map((key, index) => ({
        id: ids[index]!,
        broker: key.broker,
        label: key.label,
        mask: `${key.appKey.slice(0, 4)}••••`,
        htsId: key.htsId ?? "",
        accountNo: key.accountNo ?? "",
      }));
      if (accountSwitched) {
        this.accountSwitchRevision += 1;
        this.formIntent = null;
        this.syncBrokerFields();
      }
      this.renderList();
      this.updateFormFold();
    });
    this.refreshQueue = next.catch(() => {});
    return next;
  }

  private renderList(): void {
    const single = this.viewMode === "key";
    const rows = single ? this.keyRows.filter((row) => row.id === this.keyId) : this.viewMode === "add" ? [] : this.keyRows;
    const signature = JSON.stringify([this.shownAccount, this.viewMode, rows.map((row) => [row.id, row.label])]);
    if (signature !== this.listSignature) {
      this.listSignature = signature;
      const account = this.shownAccount;
      const items = single && rows.length === 0 ? [element("li", { role: "status" }, KEY_NOT_FOUND)] : rows.map((row) => (single ? this.singleKeyItem(account, row) : this.keyItem(account, row)));
      this.list.replaceChildren(...items);
    }
    this.updateListVisibility();
  }

  private keyItem(account: VaultAccountId | null, row: KeyRow): HTMLLIElement {
    const removal: HTMLButtonElement = element("button", { type: "button", className: "vault-btn", onclick: () => this.confirmRemoval(account, row, removal) }, "삭제");
    return element(
      "li",
      {},
      element("span", { className: "vault-key-label" }, `${BROKER_NAMES[row.broker].shortName} · ${row.label}`),
      element("span", { className: "vault-key-mask" }, row.mask),
      removal,
    );
  }

  private confirmRemoval(account: VaultAccountId | null, row: KeyRow, opener: HTMLButtonElement, replaced: HTMLElement = opener): void {
    const restore = () => {
      group.replaceWith(replaced);
      opener.focus();
    };
    const question = element("p", { id: `vault-confirm-${row.id}` }, "이 키를 삭제할까요? 다시 쓰려면 키를 새로 등록해야 합니다.");
    const confirm = element("button", { type: "button", className: "vault-btn-danger", onclick: () => {
      restore();
      void this.remove(account, row.id);
    } }, "키 삭제");
    const cancel = element("button", { type: "button", className: "vault-btn", onclick: restore }, "취소");
    const group = element("div", { className: "vault-confirm", role: "group" }, question, confirm, cancel);
    group.setAttribute("aria-labelledby", question.id);
    group.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      restore();
    });
    replaced.replaceWith(group);
    cancel.focus();
  }

  private singleKeyItem(account: VaultAccountId | null, row: KeyRow): HTMLLIElement {
    const removal: HTMLButtonElement = element("button", { type: "button", className: "vault-btn-danger vault-btn-sm", onclick: () => this.confirmRemoval(account, row, removal, actions) }, "키 삭제");
    const actions: HTMLDivElement = element(
      "div",
      { className: "vault-actions" },
      element("button", { type: "button", className: "vault-btn vault-btn-sm", onclick: () => this.openForm("replace") }, "새 키로 바꾸기"),
      removal,
    );
    return element("li", {}, element("span", { className: "vault-key-label" }, "앱키 ", element("span", { className: "vault-key-mask" }, row.mask)), actions);
  }

  private async readKeys(scoped: AccountVaultStore): Promise<{ readonly keys: StoredKey[]; readonly ids: string[] }> {
    const keys = await scoped.keys();
    return { keys, ids: await Promise.all(keys.map(keyIdOf)) };
  }

  private async remove(expectedAccount: VaultAccountId | null, id: string): Promise<void> {
    const revision = this.formRevision;
    const uiRevision = this.uiRevision;
    const targetKeyId = this.keyId;
    const sameScreen = () => this.formRevision === revision && this.keyId === targetKeyId;
    const isTargetShown = () => sameScreen() && this.shownAccount === expectedAccount;
    const account = await this.resolveAccountOrClear(sameScreen, "로그인 상태를 확인할 수 없어 키를 삭제할 수 없습니다.");
    if (account === null) return;
    if (account !== expectedAccount) {
      await this.refresh().catch(() => {});
      if (this.uiRevision === uiRevision && this.keyId === targetKeyId && this.shownAccount === account) {
        this.note.textContent = "로그인 계정이 바뀌어 키 목록을 새로 불러왔습니다.";
      }
      return;
    }
    try {
      const scoped = await this.store.forAccount(account);
      const { keys, ids } = await this.readKeys(scoped);
      if (!ids.includes(id)) {
        await this.refresh().catch(() => {});
        if (isTargetShown()) this.note.textContent = KEY_NOT_FOUND;
        return;
      }
      await scoped.saveKeys(
        keys.filter((_, index) => ids[index] !== id),
        { kind: "drop", id },
      );
    } catch {
      if (isTargetShown()) this.note.textContent = KEY_REMOVE_FAILED;
      return;
    }
    const stillShown = isTargetShown();
    await this.refresh().catch(() => {});
    if (stillShown && isTargetShown()) {
      this.note.textContent = "키를 지웠습니다. 다시 연결하면 남은 키만 씁니다.";
    }
    this.reply({ type: "changed", reason: "key_removed", status: this.status() });
    this.postVaultBroadcast({ type: "changed", reason: "key_removed", account });
  }

  private renderShapeHint(container: HTMLElement, issue: KeyShapeIssue | null, trimmed: boolean, pasteBlocked: boolean, applySuggested: (value: string) => void): void {
    const nodes: Node[] = [];
    if (pasteBlocked) {
      const blocked = element("span", { className: "vault-shape-hint", role: "alert" }, PASTE_BLOCKED_NOTICE);
      blocked.dataset.severity = "warning";
      nodes.push(blocked);
    }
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
    const broker = element("select", { name: "broker", ariaLabel: "증권사" }, ...BROKERS_IN_ORDER.map((id) => element("option", { value: id }, BROKER_NAMES[id].shortName)));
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
    let blockedPaste: HTMLInputElement | null = null;

    const updateHints = () => {
      const shape = checkKeyPairShape(appKey.value, appSecret.value);
      this.renderShapeHint(appKeyHint, shape.appKey, appKeyTrimmed, blockedPaste === appKey, (value) => {
        appKey.value = value;
        appKeyTrimmed = false;
        updateHints();
      });
      this.renderShapeHint(appSecretHint, shape.appSecret, appSecretTrimmed, blockedPaste === appSecret, (value) => {
        appSecret.value = value;
        appSecretTrimmed = false;
        updateHints();
      });
    };

    const clearHints = () => {
      appSecret.type = "password";
      peekSecret.textContent = "보기";
      appKeyTrimmed = false;
      appSecretTrimmed = false;
      blockedPaste = null;
      updateHints();
    };
    this.clearFormHints = clearHints;
    const pasteInto = (input: HTMLInputElement, setTrimmed: (flag: boolean) => void) => {
      const reading = navigator.clipboard?.readText() ?? Promise.reject(new Error("clipboard unavailable"));
      void reading.then(
        (raw) => {
          const result = trimKeyInput(raw);
          input.value = result.value;
          setTrimmed(result.trimmed);
          blockedPaste = null;
          updateHints();
        },
        () => {
          blockedPaste = input;
          updateHints();
          input.focus();
        },
      );
    };

    appKey.addEventListener("input", () => {
      appKeyTrimmed = false;
      blockedPaste = null;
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
      blockedPaste = null;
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
    const submitButton = element("button", { type: "submit", className: "vault-btn-primary" }, "키 저장");
    const activeBroker = (): VaultBroker => (this.viewMode === "list" ? (isBroker(broker.value) ? broker.value : this.keysBroker) : this.keysBroker);
    this.syncBrokerFields = () => {
      const active = activeBroker();
      brokerField.hidden = this.viewMode !== "list";
      htsField.hidden = !takesKeyField(active, "hts_id");
      accountField.hidden = !takesKeyField(active, "account_no");
      const keptLabel = this.viewMode === "key" ? this.keyRow()?.label : undefined;
      label.placeholder = keptLabel === undefined ? `${BROKER_NAMES[active].keyLabelPrefix} 1 (비우면 자동 지정)` : `비우면 지금 이름(${keptLabel}) 유지`;
      brokerNote.textContent = `${BROKER_NAMES[active].name} 키를 ${this.formIntent === "replace" ? "새 값으로 바꿉니다" : "넣습니다"}.`;
      submitButton.textContent = this.viewMode === "add" ? `${BROKER_NAMES[active].shortName} 키 저장` : "키 저장";
    };
    broker.addEventListener("change", () => this.syncBrokerFields());

    const form = element(
      "form",
      { className: "vault-form" },
      brokerField,
      brokerNote,
      appKeyField,
      appSecretField,
      accountField,
      htsField,
      labelField,
      element("div", { className: "vault-form-actions" }, this.cancelReplace, submitButton),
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
      blockedPaste = null;
      updateHints();
      void (this.viewMode === "key" ? this.replace(key) : this.add(key).then((saved) => { if (saved) form.reset(); }));
    });
    this.form = form;
    this.syncBrokerFields();
    this.formWrap.replaceChildren(this.savedActions, form);
    this.root.replaceChildren(this.heading, this.lead, this.list, this.formWrap, this.prompt, this.note);
  }

  private async add(key: StoredKey): Promise<boolean> {
    const expectedAccount = this.shownAccount;
    const targetView = this.viewMode;
    const intent = this.formIntent;
    const revision = this.formRevision;
    const uiRevision = this.uiRevision;
    const sameScreen = () => this.formRevision === revision;
    const isTargetShown = () => sameScreen() && this.shownAccount === expectedAccount;
    const account = await this.resolveAccountOrClear(sameScreen, KEY_SAVE_REQUIRES_SESSION);
    if (account === null) return false;
    if (expectedAccount !== null && account !== expectedAccount) {
      await this.refresh().catch(() => {});
      if (this.uiRevision === uiRevision && this.shownAccount === account) {
        this.note.textContent = "로그인 계정이 바뀌어 키 목록을 새로 불러왔습니다.";
      }
      return false;
    }
    let scoped: AccountVaultStore;
    let keys: StoredKey[];
    try {
      scoped = await this.store.forAccount(account);
      keys = await scoped.keys();
    } catch {
      if (isTargetShown()) this.note.textContent = KEY_SAVE_FAILED;
      return false;
    }
    const label = key.label || defaultVaultKeyLabel(keys.map((stored) => stored.label), key.broker);
    const normalized: StoredKey = { ...key, label };
    const problem = keyProblem(normalized);
    if (problem !== null) {
      if (isTargetShown()) this.note.textContent = problem;
      return false;
    }
    if (keys.length >= MAX_KEYS) {
      if (isTargetShown()) this.note.textContent = "키는 10개까지 저장합니다.";
      return false;
    }
    const sameBroker = keys.filter((stored) => stored.broker === normalized.broker);
    const replaced =
      targetView === "keys" && intent === "replace" && sameBroker.length === 1
        ? (sameBroker[0] ?? null)
        : null;
    const remaining =
      replaced !== null
        ? keys.filter((stored) => stored.broker !== normalized.broker)
        : keys.filter((stored) => !(stored.broker === normalized.broker && stored.appKey === normalized.appKey));
    try {
      const disabled: DisabledKeyUpdate | undefined =
        replaced !== null && replaced.appKey !== normalized.appKey
          ? { kind: "transfer", from: await keyIdOf(replaced), to: await keyIdOf(normalized) }
          : undefined;
      await scoped.saveKeys([...remaining, normalized], disabled);
    } catch {
      if (isTargetShown()) this.note.textContent = KEY_SAVE_FAILED;
      return false;
    }
    const stillShown = isTargetShown();
    if (stillShown) {
      this.formIntent = null;
      this.syncBrokerFields();
    }
    await this.refresh().catch(() => {});
    const stillOnTarget = stillShown && this.formRevision === revision && this.shownAccount === account;
    if (stillOnTarget) this.note.textContent = "키를 저장했습니다.";
    this.reply({ type: "changed", reason: "key_saved", status: this.status() });
    this.postVaultBroadcast({ type: "changed", reason: "key_saved", account });
    return stillOnTarget;
  }

  private async replace(draft: StoredKey): Promise<void> {
    const expectedAccount = this.shownAccount;
    const targetId = this.keyId;
    const revision = this.formRevision;
    const uiRevision = this.uiRevision;
    const sameScreen = () => this.formRevision === revision && this.viewMode === "key" && this.keyId === targetId;
    const isTargetShown = () => sameScreen() && this.shownAccount === expectedAccount;
    const account = await this.resolveAccountOrClear(sameScreen, KEY_SAVE_REQUIRES_SESSION);
    if (account === null) return;
    if (account !== expectedAccount || targetId === null) {
      if (this.formRevision === revision) {
        this.formIntent = null;
        this.syncBrokerFields();
        this.updateFormFold();
      }
      await this.refresh().catch(() => {});
      if (this.uiRevision === uiRevision && this.shownAccount === account) {
        this.note.textContent = "로그인 계정이 바뀌어 키 목록을 새로 불러왔습니다.";
      }
      return;
    }
    let scoped: AccountVaultStore;
    let keys: StoredKey[];
    let ids: string[];
    try {
      scoped = await this.store.forAccount(account);
      ({ keys, ids } = await this.readKeys(scoped));
    } catch {
      if (isTargetShown()) this.note.textContent = KEY_SAVE_FAILED;
      return;
    }
    const index = ids.indexOf(targetId);
    if (index < 0) {
      if (isTargetShown()) {
        this.formIntent = null;
        this.syncBrokerFields();
        this.updateFormFold();
      }
      await this.refresh().catch(() => {});
      if (isTargetShown()) this.note.textContent = KEY_NOT_FOUND;
      return;
    }
    const current = keys[index]!;
    const replacement: StoredKey = { ...draft, broker: current.broker, label: draft.label || current.label };
    const problem = keyProblem(replacement);
    if (problem !== null) {
      if (isTargetShown()) this.note.textContent = problem;
      return;
    }
    const replacementId = await keyIdOf(replacement);
    if (ids.some((id, other) => other !== index && id === replacementId)) {
      if (isTargetShown()) this.note.textContent = "이미 저장된 다른 키와 같은 앱키입니다. 저장하지 않았습니다.";
      return;
    }
    try {
      await scoped.saveKeys(
        keys.map((stored, position) => (position === index ? replacement : stored)),
        targetId !== replacementId ? { kind: "transfer", from: targetId, to: replacementId } : undefined,
      );
    } catch {
      if (isTargetShown()) this.note.textContent = KEY_SAVE_FAILED;
      return;
    }
    const stillShown = isTargetShown();
    if (stillShown) {
      this.keyId = replacementId;
      this.formIntent = null;
      this.syncBrokerFields();
    }
    await this.refresh().catch(() => {});
    if (stillShown && this.formRevision === revision && this.viewMode === "key" && this.keyId === replacementId && this.shownAccount === account) {
      this.note.textContent = "키를 바꿨습니다.";
    }
    this.reply({ type: "changed", reason: "key_saved", status: this.status() });
    this.postVaultBroadcast({ type: "changed", reason: "key_saved", account });
  }
}

function embeddedByApp(config: VaultConfig): boolean {
  if (window.parent === window) return false;
  const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  return !ancestors || (ancestors.length === 1 && ancestors[0] === config.appOrigin);
}

function announceUnavailable(targetOrigin = "*"): void {
  if (window.parent === window) return;
  const reply: VaultReply = { type: "unavailable" };
  window.parent.postMessage(reply, targetOrigin);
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
    root.textContent = "금고는 리트레이딩 앱 화면 안에서만 엽니다.";
    announceUnavailable();
    return;
  }
  const manageMode = new URLSearchParams(location.search).get("mode") === "manage";
  let store: VaultStore;
  try {
    store = await VaultStore.open();
  } catch {
    root.textContent = STORE_OPEN_FAILED;
    announceUnavailable(config.appOrigin);
    return;
  }
  await new Vault(config, store, root, manageMode).start();
}

void main();
