import { useQuery } from "@tanstack/react-query";
import { fetchMyLevel, type MyLevelSummary } from "../../api/community";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { MAX_LEVEL } from "../community/levelModel";

export type MyStanding =
  | { readonly kind: "none" }
  | { readonly kind: "operator"; readonly accountId: string }
  | { readonly kind: "member"; readonly accountId: string; readonly level: number; readonly summary: MyLevelSummary };

export function useMyStanding(): MyStanding {
  const publicMode = usePublicMode();
  const account = useAccountStore((s) => s.status);
  const isOperator = useIsOperator();
  const accountId = publicMode && account?.state === "signed_in" ? account.accountId : null;
  const { data } = useQuery({
    queryKey: ["community", "my-level", accountId],
    queryFn: ({ signal }) => fetchMyLevel(signal),
    enabled: accountId !== null && !isOperator,
    staleTime: 30_000,
  });
  if (accountId === null) return { kind: "none" };
  if (isOperator) return { kind: "operator", accountId };
  if (!data || data.isOperator || data.level === null) return { kind: "none" };
  return { kind: "member", accountId, level: data.level, summary: data };
}

export const pointsToNextLevel = ({ level, pointsToNextLevel: points }: MyLevelSummary): number | null =>
  level === null || level >= MAX_LEVEL ? null : points;
