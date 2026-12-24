import { useQuery } from "@tanstack/react-query";
import type { AccountProvider, ExternalProvider } from "../../api/accountTypes";
import { fetchLoginMethods } from "../../session/emailLogin";

const EXTERNAL_ONLY: readonly ExternalProvider[] = ["google", "naver"];

export function useLoginMethods(): readonly AccountProvider[] | null {
  const { data, isError } = useQuery({ queryKey: ["login-methods"], queryFn: fetchLoginMethods, retry: false, staleTime: 60_000 });
  return data ?? (isError ? EXTERNAL_ONLY : null);
}
