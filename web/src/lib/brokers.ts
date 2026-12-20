import type { Broker } from "../api/generated/Broker";
import { BROKER_PROFILE, BROKER_PROFILES } from "../api/generated/brokerProfiles";
import type { KeyField } from "../api/generated/contract/profile/KeyField";
import type { TradingCapabilities } from "../api/generated/contract/profile/TradingCapabilities";

type InputField = "alias" | "appKey" | "appSecret" | "accountNo" | "htsId";

export interface BrokerEntry {
  name: string;
  shortName: string;
  blurb: string;
  inputFields: readonly InputField[];
  sourceNote: string | null;
  realtimeLimit: number | null;
  trading: TradingCapabilities;
}

type BrokerText = Pick<BrokerEntry, "name" | "shortName" | "blurb" | "sourceNote" | "realtimeLimit">;

const BROKER_TEXT: Record<Broker, BrokerText> = {
  kiwoom: { name: "키움증권", shortName: "키움", blurb: "앱키와 시크릿으로 연결합니다", sourceNote: null, realtimeLimit: null },
  kis: { name: "한국투자증권", shortName: "한투", blurb: "앱키·시크릿과 계좌번호로 연결합니다", sourceNote: "이 키의 시세는 분봉을 1분봉에서 만들고, 실시간은 40건까지입니다", realtimeLimit: 40 },
  toss: { name: "토스증권", shortName: "토스", blurb: "앱키와 시크릿으로 연결합니다", sourceNote: "토스증권은 통합(SOR) 시세만 제공하며 실시간은 99건까지입니다", realtimeLimit: 99 },
};

const INPUT_OF_KEY_FIELD: Record<KeyField, InputField> = { app_key: "appKey", app_secret: "appSecret", account_no: "accountNo", hts_id: "htsId" };

const entryOf = (broker: Broker): BrokerEntry => {
  const profile = BROKER_PROFILE[broker];
  return { ...BROKER_TEXT[broker], inputFields: ["alias", ...profile.keyFields.map((field) => INPUT_OF_KEY_FIELD[field])], trading: profile.trading };
};

export const BROKERS: Record<Broker, BrokerEntry> = { kiwoom: entryOf("kiwoom"), kis: entryOf("kis"), toss: entryOf("toss") };

export const brokerOrder = (): Broker[] => BROKER_PROFILES.map((profile) => profile.broker);

export const UNREACHABLE_TEXT = "증권사에 닿지 못함";

export const neutralBrokerName = (broker: Broker): string => `증권사 ${brokerOrder().indexOf(broker) + 1}`;

export const brokerTagAmong = (broker: Broker, among: readonly { readonly broker: Broker }[]): string | null =>
  among.some((other) => other.broker !== broker) ? neutralBrokerName(broker) : null;

export const isBroker = (value: string | undefined): value is Broker => value !== undefined && Object.hasOwn(BROKER_PROFILE, value);

export const takesAccountNumber = (broker: Broker): boolean => BROKER_PROFILE[broker].keyFields.includes("account_no");
