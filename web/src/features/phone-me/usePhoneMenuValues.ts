import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { fetchMyRequests } from "../../api/requests";
import { formatPercent } from "../../lib/format";
import { useCommPanelStore } from "../../stores/commPanel";
import { nameOf } from "../backtest-page/drawer";
import { readDraft } from "../backtest-page/draft";
import { getRunStore } from "../backtest-page/runs";
import { formatWon, todayKstIso } from "../journal-page/journalEngine";
import { salePnl } from "../journal-page/realizedTrades";
import { useRealizedSales } from "../journal-page/useRealizedSales";
import { useOrderAccount } from "../order/useOrderAccount";
import type { PhonePlaceId } from "../phone-shell/places";
import { usePhoneQuoteStatus } from "./usePhoneQuoteStatus";

export interface PhoneMenuValue {
  readonly text: string;
  readonly tail?: string;
  readonly direction?: "up" | "down";
}

export type PhoneMenuValues = Partial<Record<PhonePlaceId, PhoneMenuValue>>;

function useTodayProfit(): PhoneMenuValue | undefined {
  const account = useOrderAccount().current;
  const accountRef = account?.state === "on" ? account.ref : null;
  const today = todayKstIso();
  const { data } = useRealizedSales(accountRef, [[today, today]], accountRef !== null, today);
  if (accountRef === null || data === undefined || data.length === 0) return undefined;
  const net = data.reduce((sum, sale) => sum + salePnl(sale, true), 0);
  return { text: `오늘 ${formatWon(net)}원`, direction: net > 0 ? "up" : net < 0 ? "down" : undefined };
}

function useLastBacktest(): PhoneMenuValue | undefined {
  const [value, setValue] = useState<PhoneMenuValue>();
  useEffect(() => {
    let live = true;
    const name = nameOf(readDraft().source);
    getRunStore()
      .list(name)
      .then(([run]) => {
        const total = run?.metrics.totalReturn;
        if (live && total !== undefined && total !== null && Number.isFinite(total)) {
          setValue({ text: name, tail: formatPercent(total * 100) });
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return value;
}

export function usePhoneMenuValues(requestsShown: boolean): PhoneMenuValues {
  const journal = useTodayProfit();
  const backtest = useLastBacktest();
  const online = useCommPanelStore((s) => s.onlineCount);
  const requests = useQuery({
    queryKey: ["requests", "list"] as const,
    queryFn: ({ signal }) => fetchMyRequests(signal),
    staleTime: 15_000,
    enabled: requestsShown,
    retry: false,
  });
  const unread = requests.data?.unreadCount ?? 0;
  const quote = usePhoneQuoteStatus();
  return {
    journal,
    backtest,
    chat: online === null ? undefined : { text: `${online}명 접속` },
    requests: unread > 0 ? { text: `새 답변 ${unread}` } : undefined,
    settings: { text: `시세 ${quote.text}` },
  };
}
