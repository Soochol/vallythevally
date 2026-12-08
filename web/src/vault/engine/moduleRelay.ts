export interface ModulePort<Request> {
  postMessage(message: Request): void;
}

export class ModuleRelay<Request, Port extends ModulePort<Request>> {
  private readonly candidates = new Set<Port>();
  private asked: Port | null = null;

  constructor(private readonly request: Request) {}

  get exhausted(): boolean {
    return this.candidates.size === 0;
  }

  offer(port: Port): void {
    this.candidates.add(port);
    this.askIfIdle();
  }

  withdraw(port: Port): boolean {
    if (!this.candidates.delete(port)) return false;
    if (this.asked === port) {
      this.asked = null;
      this.askIfIdle();
    }
    return true;
  }

  private askIfIdle(): void {
    if (this.asked !== null) return;
    const next = this.candidates.values().next();
    if (next.done) return;
    this.asked = next.value;
    next.value.postMessage(this.request);
  }
}
