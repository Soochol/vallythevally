import { vi } from "vitest";

const QUIET_TURNS = 50;

const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function untilIdle(worksOutside: () => boolean = () => false): Promise<void> {
  for (let quiet = 0; quiet < QUIET_TURNS; quiet = worksOutside() ? 0 : quiet + 1) await nextTurn();
}

export function watchCryptoWork(): () => boolean {
  let working = 0;
  const subtle = crypto.subtle;
  for (const name of ["digest", "encrypt", "decrypt", "sign", "importKey", "deriveKey", "deriveBits", "generateKey"] as const) {
    const run = subtle[name].bind(subtle) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(subtle, name).mockImplementation(((...args: unknown[]) => {
      working += 1;
      return run(...args).finally(() => {
        working -= 1;
      });
    }) as never);
  }
  return () => working > 0;
}
