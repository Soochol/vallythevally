import { useLayoutEffect, useState } from "react";

const COPIED_CODE_MS = 2000;

export function useCopiedCode(source: string): { readonly said: string | null; copy(): void } {
  const [said, setSaid] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), COPIED_CODE_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(source);
      setSaid("코드를 복사했습니다");
    } catch {
      setSaid("코드를 복사하지 못했습니다");
    }
  };
  return { said, copy: () => void copy() };
}
