import { useServerModeStore } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import type { NavVisibility } from "./railModel";

export function useNavVisibility(): NavVisibility {
  const operator = useIsOperator();
  const account = useAccountStore((s) => s.status?.state);
  const visitorAccess = useServerModeStore((s) => s.visitorAccess);
  return { operator, signedIn: account === "signed_in", visitorAccess: account === "signed_out" ? visitorAccess : undefined };
}
