import { type KisBridgeConfig, parseKisBridgeConfig } from "./kisBridge";
import { parseTossBridgeConfig, type TossBridgeConfig } from "./tossBridge";

export interface ShellBridges {
  readonly kis: KisBridgeConfig | null;
  readonly toss: TossBridgeConfig | null;
}

export interface AnnouncedBridges {
  readonly kis: KisBridgeConfig | undefined;
  readonly toss: TossBridgeConfig | null | undefined;
}

export const NO_BRIDGES: ShellBridges = { kis: null, toss: null };

export const openBridges = ({ kis, toss }: ShellBridges): { readonly kis: boolean; readonly toss: boolean } => ({ kis: kis !== null, toss: toss !== null });

export function announceBridges(current: ShellBridges, announced: AnnouncedBridges): ShellBridges {
  const kis = announced.kis === undefined ? current.kis : parseKisBridgeConfig(announced.kis);
  const toss = announced.toss === undefined ? current.toss : announced.toss === null ? null : parseTossBridgeConfig(announced.toss);
  const malformed = (announced.kis !== undefined && kis === null) || (announced.toss != null && toss === null);
  if (malformed || (sameKis(current.kis, kis) && sameToss(current.toss, toss))) return current;
  return { kis, toss };
}

const sameKis = (a: KisBridgeConfig | null, b: KisBridgeConfig | null): boolean => a?.port === b?.port && a?.ticket === b?.ticket && a?.env === b?.env;

const sameToss = (a: TossBridgeConfig | null, b: TossBridgeConfig | null): boolean => a?.port === b?.port && a?.ticket === b?.ticket;
