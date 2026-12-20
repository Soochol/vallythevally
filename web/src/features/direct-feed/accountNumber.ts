import type { Broker } from "../../api/generated/contract/Broker";

const digitsOf = (account: string): string => account.replace(/\D/g, "");

export const maskedTail = (tail: string): string => `****-**${tail}`;

export const maskedAccount = (account: string): string => maskedTail(digitsOf(account).slice(6, 8));

export const fullAccount = (broker: Broker, account: string): string => {
  const digits = digitsOf(account);
  if (broker === "kis") return `${digits.slice(0, 8)}-${digits.slice(8, 10)}`;
  if (broker === "toss") return account.includes("-") ? account : digits;
  return `${digits.slice(0, 4)}-${digits.slice(4, 8)}`;
};
