import type { Broker } from "../../api/generated/contract/Broker";

const digitsOf = (account: string): string => account.replace(/\D/g, "");

export const maskedAccount = (account: string): string => `****-**${digitsOf(account).slice(6, 8)}`;

export const fullAccount = (broker: Broker, account: string): string => {
  const digits = digitsOf(account);
  return broker === "kis" ? `${digits.slice(0, 8)}-${digits.slice(8, 10)}` : digits.slice(0, 8);
};
