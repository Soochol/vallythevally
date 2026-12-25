import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { fetchEtfStockNews } from "../../api/etf";
import { claimEtfNews, earliestFollowed, useEtfAlertsStore } from "../../stores/etfAlerts";
import { useSelectionStore } from "../../stores/selection";
import { ringSentence } from "./etfAlertText";

const CHECK_MS = 30 * 60_000;

export function EtfAlertHost() {
  const rules = useEtfAlertsStore((s) => s.rules);
  const showToast = useSelectionStore((s) => s.showToast);
  const codes = rules.map((rule) => rule.code).toSorted();
  const since = earliestFollowed(rules);
  const { data: news } = useQuery({
    queryKey: ["etf", "stock-news", codes.join(","), since],
    queryFn: async ({ signal }) => ({ askedCodes: new Set(codes), news: await fetchEtfStockNews(codes, since, signal) }),
    enabled: codes.length > 0,
    staleTime: CHECK_MS,
    refetchInterval: CHECK_MS,
  });
  useEffect(() => {
    if (news === undefined) return;
    void claimEtfNews(news.askedCodes, news.news).then((rings) => {
      const [first] = rings;
      if (first === undefined) return;
      showToast(rings.length === 1 ? ringSentence(first) : `${ringSentence(first)}. ETF 알림이 ${rings.length - 1}건 더 있습니다`);
    });
  }, [news, showToast]);
  return null;
}
