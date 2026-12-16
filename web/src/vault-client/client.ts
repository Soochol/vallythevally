import { isVaultHeight, type VaultCommand, type VaultReply, type VaultStatus, type VaultTheme } from "../vault/protocol";

type Answer = Extract<VaultReply, { type: "result" | "failed" | "sync_sealed" }>;

type IpAnswer = Extract<VaultReply, { type: "public_ip" | "failed" }>;

type Pending = (reply: VaultReply) => void;

type KeyChangeWatcher = (status: VaultStatus, elsewhere: boolean) => void;

type RequestCommand = Exclude<VaultCommand, { type: "public_ip" }> extends infer C ? (C extends { id: number } ? Omit<C, "id"> : never) : never;

type ViewRequest = Extract<RequestCommand, { type: "view" }>;

export interface VaultWindow {
  postMessage(message: unknown, targetOrigin: string): void;
}

export class VaultClient {
  private next = 1;
  private theme: VaultTheme | null = null;
  private lastView: ViewRequest | null = null;
  private readonly pending = new Map<number, Pending>();
  private readonly readyWatchers = new Set<(status: VaultStatus) => void>();
  private readonly keyRemovedWatchers = new Set<KeyChangeWatcher>();
  private readonly keySavedWatchers = new Set<KeyChangeWatcher>();
  private readonly unavailableWatchers = new Set<() => void>();
  private readonly promptWatchers = new Set<(open: boolean) => void>();
  private readonly escapeWatchers = new Set<() => void>();
  private readonly heightWatchers = new Set<(px: number) => void>();

  constructor(
    private readonly target: () => VaultWindow | null,
    private readonly origin: string,
  ) {}

  receive(event: Pick<MessageEvent, "origin" | "source" | "data">): void {
    const target = this.target();
    if (event.origin !== this.origin || !target || event.source !== target) return;
    const reply = event.data as VaultReply;
    if (typeof reply !== "object" || reply === null) return;
    if (reply.type === "ready") {
      for (const watcher of this.readyWatchers) watcher(reply.status);
      return;
    }
    if (reply.type === "unavailable") {
      for (const watcher of this.unavailableWatchers) watcher();
      return;
    }
    if (reply.type === "changed") {
      const watchers = reply.reason === "key_saved" ? this.keySavedWatchers : this.keyRemovedWatchers;
      for (const watcher of watchers) watcher(reply.status, reply.elsewhere === true);
      return;
    }
    if (reply.type === "height") {
      if (isVaultHeight(reply.px)) {
        for (const watcher of this.heightWatchers) watcher(reply.px);
      }
      return;
    }
    if (reply.type === "escape") {
      for (const watcher of this.escapeWatchers) watcher();
      return;
    }
    if (reply.type === "prompt") {
      if (typeof reply.open === "boolean") {
        for (const watcher of this.promptWatchers) watcher(reply.open);
      }
      return;
    }
    if (reply.type !== "result" && reply.type !== "failed" && reply.type !== "sync_sealed" && reply.type !== "public_ip") return;
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    this.pending.delete(reply.id);
    pending(reply);
  }

  onKeyRemoved(watcher: KeyChangeWatcher): () => void {
    this.keyRemovedWatchers.add(watcher);
    return () => this.keyRemovedWatchers.delete(watcher);
  }

  onKeySaved(watcher: KeyChangeWatcher): () => void {
    this.keySavedWatchers.add(watcher);
    return () => this.keySavedWatchers.delete(watcher);
  }

  onReady(watcher: (status: VaultStatus) => void): () => void {
    this.readyWatchers.add(watcher);
    return () => this.readyWatchers.delete(watcher);
  }

  onUnavailable(watcher: () => void): () => void {
    this.unavailableWatchers.add(watcher);
    return () => this.unavailableWatchers.delete(watcher);
  }

  onPrompt(watcher: (open: boolean) => void): () => void {
    this.promptWatchers.add(watcher);
    return () => this.promptWatchers.delete(watcher);
  }

  onEscape(watcher: () => void): () => void {
    this.escapeWatchers.add(watcher);
    return () => this.escapeWatchers.delete(watcher);
  }

  onHeight(watcher: (px: number) => void): () => void {
    this.heightWatchers.add(watcher);
    return () => this.heightWatchers.delete(watcher);
  }

  setTheme(theme: VaultTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    if (this.lastView) void this.request(this.lastView).catch(() => undefined);
  }

  request(command: RequestCommand): Promise<Answer> {
    if (command.type !== "view") return this.send(command) as Promise<Answer>;
    this.lastView = command;
    return this.send(this.theme ? { ...command, theme: this.theme } : command) as Promise<Answer>;
  }

  requestPublicIp(): Promise<IpAnswer> {
    return this.send({ type: "public_ip" }) as Promise<IpAnswer>;
  }

  private send(command: object): Promise<VaultReply> {
    const target = this.target();
    if (!target) return Promise.reject(new Error("금고 창이 없다"));
    const id = this.next++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      target.postMessage({ ...command, id }, this.origin);
    });
  }
}
