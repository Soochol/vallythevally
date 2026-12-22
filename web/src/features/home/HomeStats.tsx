import { FUTURES_GROUP_NOTE, type TickerItem } from "../status/indexTicker";
import type { HomeStat } from "./homeModel";

export function HomeStats({ stats, futures }: { readonly stats: readonly HomeStat[]; readonly futures: readonly TickerItem[] }) {
  return (
    <section className="home-stats" data-home-section="indices" aria-label="시장 요약">
      <dl>
        {stats.map((stat) => (
          <div key={stat.id} className="home-stat" data-home-stat={stat.id}>
            <dt>{stat.label}</dt>
            <dd className="home-stat-value num">{stat.valueText}</dd>
            {stat.rateText !== null && (
              <dd className="home-stat-rate num" data-tone={stat.direction}>
                {stat.rateText}
              </dd>
            )}
          </div>
        ))}
        {futures.map((item) => (
          <div key={item.id} className="home-stat" data-home-futures={item.id}>
            <dt>{item.label} 선물</dt>
            <dd className="home-stat-value num">{item.priceText}</dd>
            <dd className="home-stat-rate num">
              <span data-tone={item.tone}>{item.rateText ?? "—"}</span> <small>{FUTURES_GROUP_NOTE.trail}</small>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
