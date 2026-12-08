export const OLDER_LOADING_DELAY_MS = 250;

export class OlderFillSchedule {
  private frame: number | null = null;
  private loadingTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private readonly cover: () => void,
    private readonly showLoading: () => void,
  ) {}

  coverNextFrame(): void {
    if (this.frame !== null || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.cover();
    });
  }

  showLoadingLater(): void {
    if (this.loadingTimer !== null || this.disposed) return;
    this.loadingTimer = setTimeout(() => {
      this.loadingTimer = null;
      this.showLoading();
    }, OLDER_LOADING_DELAY_MS);
  }

  cancelLoading(): void {
    if (this.loadingTimer !== null) clearTimeout(this.loadingTimer);
    this.loadingTimer = null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelLoading();
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}
