use std::collections::HashSet;
use std::future::Future;
use std::path::Path;
use std::sync::Mutex;

use browser_contract::Market as ApiMarket;
use broker_io::market_source::{OverviewSource, Priority, ProgramDay, SourceError, TradingDay};
use domain::{KstDate, TimeOfDay};
use serde_json::Value;
use shared_data::Broker;
use shared_data::flow_days::{FlowDayRecord, FlowDetail, FlowInvestors, FlowProgram, MAX_RETAINED_DAYS, ledger_path, merge_days, read_records};

use super::source_of;
use crate::shared::job::{JobCall, JobError, JobFuture, JobWindow, SharedJob};

const OPENS_AT: TimeOfDay = match TimeOfDay::hms(16, 20, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const CLOSES_AT: TimeOfDay = match TimeOfDay::hms(20, 0, 0) {
    Some(time) => time,
    None => unreachable!(),
};
const MARKETS: [ApiMarket; 2] = [ApiMarket::Kospi, ApiMarket::Kosdaq];
pub(crate) const INVESTOR_DAYS_PER_RUN: usize = 20;
const MAX_WALK_PAGES: usize = 16;

fn earliest_investor_day(market: ApiMarket) -> KstDate {
    match market {
        ApiMarket::Kospi => KstDate::new(2016, 12, 16),
        ApiMarket::Kosdaq => KstDate::new(2021, 12, 17),
    }
    .expect("고정 날짜는 올바르다")
}

struct Plan {
    day: KstDate,
    missing: Vec<(ApiMarket, KstDate)>,
}

#[derive(Default)]
pub struct FlowDaysJob {
    plan: Mutex<Option<Plan>>,
}

fn io_error(error: std::io::Error) -> JobError {
    JobError(format!("시장 수급 원장을 다루지 못했습니다: {error}"))
}

fn source_error(what: &str, error: SourceError) -> JobError {
    JobError(format!("{what}을 받지 못했습니다: {error}"))
}

async fn walk_back<T, F, Fut>(mut fetch: F, date_of: fn(&T) -> KstDate, today: KstDate, known: &HashSet<KstDate>, enough: usize) -> Result<Vec<T>, SourceError>
where
    F: FnMut(KstDate) -> Fut,
    Fut: Future<Output = Result<Vec<T>, SourceError>>,
{
    let mut taken: Vec<T> = Vec::new();
    let mut bound = today;
    for _ in 0..MAX_WALK_PAGES {
        let page = fetch(bound.add_days(-1)).await?;
        let older: Vec<T> = page.into_iter().filter(|row| date_of(row) < bound).collect();
        let Some(oldest) = older.iter().map(date_of).min() else { break };
        let reached_known = older.iter().any(|row| known.contains(&date_of(row)));
        taken.extend(older);
        bound = oldest;
        let fresh = taken.iter().filter(|row| !known.contains(&date_of(row))).count();
        if (reached_known && known.len() + fresh >= enough) || taken.len() >= enough {
            break;
        }
    }
    taken.sort_by_key(date_of);
    Ok(taken)
}

fn known_days(ledger: &[FlowDayRecord], market: ApiMarket, has: fn(&FlowDayRecord) -> bool) -> HashSet<KstDate> {
    ledger.iter().filter(|record| record.market == market && has(record)).map(|record| record.day.0).collect()
}

fn read_ledger(path: &Path) -> Result<Vec<FlowDayRecord>, JobError> {
    Ok(read_records(path).map_err(io_error)?.map(|(rows, _)| rows).unwrap_or_default())
}

pub(crate) fn missing_investor_days(ledger: &[FlowDayRecord]) -> Vec<(ApiMarket, KstDate)> {
    let mut missing: Vec<(ApiMarket, KstDate)> = ledger
        .iter()
        .filter(|record| record.investors.is_none_or(FlowInvestors::needs_detail) && record.day.0 >= earliest_investor_day(record.market))
        .map(|record| (record.market, record.day.0))
        .collect();
    missing.sort_by_key(|(market, day)| (std::cmp::Reverse(*day), *market == ApiMarket::Kosdaq));
    missing
}

async fn refresh(source: &dyn OverviewSource, path: &Path, today: KstDate) -> Result<Vec<(ApiMarket, KstDate)>, JobError> {
    let ledger = read_ledger(path)?;
    for market in MARKETS {
        let traded = known_days(&ledger, market, |record| record.trade_value_eok.is_some());
        let trading = walk_back(|anchor| source.trading_days(market, anchor, Priority::Background), |day: &TradingDay| day.date, today, &traded, MAX_RETAINED_DAYS)
            .await
            .map_err(|error| source_error("지수 일별 거래대금", error))?;
        let programmed = known_days(&ledger, market, |record| record.program.is_some());
        let program = walk_back(|anchor| source.program_days(market, anchor, Priority::Background), |day: &ProgramDay| day.date, today, &programmed, MAX_RETAINED_DAYS)
            .await
            .map_err(|error| source_error("일별 프로그램 매매", error))?;
        let incoming = trading
            .iter()
            .map(|day| FlowDayRecord { trade_value_eok: Some(day.trade_value_eok), ..FlowDayRecord::blank(market, day.date) })
            .chain(program.iter().map(|day| FlowDayRecord {
                program: Some(FlowProgram { arbitrage_eok: day.arbitrage_eok, non_arbitrage_eok: day.non_arbitrage_eok, total_eok: day.total_eok }),
                ..FlowDayRecord::blank(market, day.date)
            }));
        merge_days(path, incoming).map_err(io_error)?;
    }
    Ok(missing_investor_days(&read_ledger(path)?))
}

impl FlowDaysJob {
    fn take_batch(&self) -> Vec<(ApiMarket, KstDate)> {
        let mut plan = self.plan.lock().unwrap_or_else(|e| e.into_inner());
        let Some(plan) = plan.as_mut() else { return Vec::new() };
        let count = plan.missing.len().min(INVESTOR_DAYS_PER_RUN);
        plan.missing.drain(..count).collect()
    }

    fn give_back(&self, first: &[(ApiMarket, KstDate)], last: &[(ApiMarket, KstDate)]) {
        let mut plan = self.plan.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(plan) = plan.as_mut() {
            plan.missing.splice(0..0, first.iter().copied());
            plan.missing.extend_from_slice(last);
        }
    }

    fn planned_for(&self, today: KstDate) -> bool {
        self.plan.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|plan| plan.day == today)
    }
}

impl SharedJob for FlowDaysJob {
    fn window(&self) -> JobWindow {
        JobWindow { start: OPENS_AT, end: CLOSES_AT }
    }

    fn brokers(&self) -> &'static [Broker] {
        &[Broker::Kiwoom]
    }

    fn check_options(&self, options: &Value) -> Result<(), String> {
        match options.is_null() {
            true => Ok(()),
            false => Err("market_flow_days는 선택값을 받지 않습니다".to_owned()),
        }
    }

    fn run<'a>(&'a self, call: JobCall<'a>) -> JobFuture<'a> {
        Box::pin(async move {
            if call.slice.index != 0 {
                return Ok(());
            }
            let (source, _) = source_of(&call.market)?;
            let path = ledger_path(call.shared_dir);
            let today = call.observation_date;
            if !self.planned_for(today) {
                let missing = refresh(source.as_ref(), &path, today).await?;
                *self.plan.lock().unwrap_or_else(|e| e.into_inner()) = Some(Plan { day: today, missing });
            }
            let batch = self.take_batch();
            let mut found = Vec::with_capacity(batch.len());
            let mut failure = None;
            for (at, (market, day)) in batch.iter().enumerate() {
                match source.investor_day(*market, *day, Priority::Background).await {
                    Ok(Some(net)) => found.push(FlowDayRecord {
                        investors: Some(FlowInvestors {
                            individual_eok: net.individual,
                            foreign_eok: net.foreign,
                            institution_eok: net.institution,
                            institution_detail: FlowDetail::from_source(net.institution_detail),
                        }),
                        ..FlowDayRecord::blank(*market, *day)
                    }),
                    Ok(None) => tracing::info!(?market, %day, "키움이 그날 종합 행을 주지 않아 투자자 순매수를 건너뜁니다"),
                    Err(error) => {
                        self.give_back(&batch[at + 1..], &batch[at..=at]);
                        failure = Some(source_error("일별 투자자 순매수", error));
                        break;
                    }
                }
            }
            let fetched: Vec<(ApiMarket, KstDate)> = found.iter().map(|record| (record.market, record.day.0)).collect();
            if let Err(error) = merge_days(&path, found) {
                self.give_back(&fetched, &[]);
                return Err(io_error(error));
            }
            failure.map_or(Ok(()), Err)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i32, m: u8, d: u8) -> KstDate {
        KstDate::new(y, m, d).unwrap()
    }

    #[test]
    fn missing_days_run_newest_first_and_skip_days_before_the_source_begins() {
        let complete = FlowDayRecord {
            investors: Some(FlowInvestors { individual_eok: 1, foreign_eok: 2, institution_eok: 3, institution_detail: FlowDetail::Unavailable }),
            ..FlowDayRecord::blank(ApiMarket::Kospi, day(2026, 12, 16))
        };
        let legacy_without_detail = FlowDayRecord {
            investors: Some(FlowInvestors { individual_eok: 4, foreign_eok: 5, institution_eok: 6, institution_detail: FlowDetail::Unchecked }),
            ..FlowDayRecord::blank(ApiMarket::Kospi, day(2026, 12, 14))
        };
        let ledger = [
            FlowDayRecord::blank(ApiMarket::Kosdaq, day(2021, 12, 16)),
            FlowDayRecord::blank(ApiMarket::Kospi, day(2021, 12, 16)),
            legacy_without_detail,
            FlowDayRecord::blank(ApiMarket::Kosdaq, day(2026, 12, 15)),
            FlowDayRecord::blank(ApiMarket::Kospi, day(2026, 12, 15)),
            complete,
            FlowDayRecord::blank(ApiMarket::Kosdaq, day(2026, 12, 16)),
        ];
        assert_eq!(
            missing_investor_days(&ledger),
            vec![
                (ApiMarket::Kosdaq, day(2026, 12, 16)),
                (ApiMarket::Kospi, day(2026, 12, 15)),
                (ApiMarket::Kosdaq, day(2026, 12, 15)),
                (ApiMarket::Kospi, day(2026, 12, 14)),
                (ApiMarket::Kospi, day(2021, 12, 16)),
            ]
        );
    }

    #[tokio::test]
    async fn walk_goes_back_page_by_page_until_it_meets_what_the_ledger_already_has() {
        let today = day(2026, 12, 18);
        let all: Vec<KstDate> = (1..=30).map(|back| today.add_days(-back)).collect();
        let mut anchors = Vec::new();
        let fetch = |anchor: KstDate| {
            anchors.push(anchor);
            let page: Vec<KstDate> = all.iter().copied().filter(|d| *d <= anchor).take(10).collect();
            async move { Ok::<_, SourceError>(page) }
        };
        let known: HashSet<KstDate> = all[12..].iter().copied().collect();
        let taken = walk_back(fetch, |d: &KstDate| *d, today, &known, 30).await.unwrap();
        assert_eq!(anchors, vec![today.add_days(-1), today.add_days(-11)]);
        assert_eq!(taken.len(), 20);
        assert_eq!(taken.first().copied(), Some(today.add_days(-20)));

        let empty = HashSet::new();
        let mut pages = 0;
        let whole = walk_back(
            |anchor: KstDate| {
                pages += 1;
                let page: Vec<KstDate> = all.iter().copied().filter(|d| *d <= anchor).take(10).collect();
                async move { Ok::<_, SourceError>(page) }
            },
            |d: &KstDate| *d,
            today,
            &empty,
            30,
        )
        .await
        .unwrap();
        assert_eq!((whole.len(), pages), (30, 3));

        let recent: HashSet<KstDate> = all[..5].iter().copied().collect();
        let mut short_pages = 0;
        let deeper = walk_back(
            |anchor: KstDate| {
                short_pages += 1;
                let page: Vec<KstDate> = all.iter().copied().filter(|d| *d <= anchor).take(10).collect();
                async move { Ok::<_, SourceError>(page) }
            },
            |d: &KstDate| *d,
            today,
            &recent,
            30,
        )
        .await
        .unwrap();
        assert_eq!((deeper.len(), short_pages), (30, 3), "원장이 짧으면 아는 날을 만나도 더 걷는다");
    }

    #[test]
    fn a_failed_day_goes_to_the_back_and_the_rest_come_first() {
        let job = FlowDaysJob::default();
        let days: Vec<(ApiMarket, KstDate)> = (1..=4).map(|d| (ApiMarket::Kospi, day(2026, 12, d))).collect();
        *job.plan.lock().unwrap() = Some(Plan { day: day(2026, 12, 18), missing: days.clone() });
        let batch = job.take_batch();
        assert_eq!(batch, days);
        job.give_back(&batch[2..], &batch[1..=1]);
        assert_eq!(job.take_batch(), vec![days[2], days[3], days[1]]);
    }

    #[tokio::test]
    async fn flow_days_job_records_detail_backfills_legacy_rows_and_never_refetches_unavailable_days() {
        use std::collections::HashMap;
        use std::sync::Arc;

        use broker_io::kiwoom::auth::KiwoomAuth;
        use broker_io::kiwoom::rest::{Access, KiwoomRest};
        use broker_io::kiwoom::transport::{HttpRequest, HttpResponse, Transport, TransportError};
        use futures::future::BoxFuture;
        use market_time::{Clock, kst};
        use serde_json::json;
        use server::config::Secret;

        use crate::protocol::KeyName;
        use crate::shared::job::{Market, Slice};

        #[derive(Clone, Default)]
        struct ScriptedKiwoom {
            ka10051_calls: Arc<Mutex<Vec<(String, String)>>>,
        }

        impl Transport for ScriptedKiwoom {
            fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, TransportError>> {
                let body: Value = serde_json::from_str(request.body.expose()).unwrap_or(Value::Null);
                let api_id = request.api_id.as_str().to_owned();
                let reply = match api_id.as_str() {
                    "au10001" => json!({"return_code": 0, "token": "t", "expires_dt": "20991231000000"}),
                    "ka20006" => {
                        let base = body["base_dt"].as_str().unwrap();
                        let rows = if base >= "20261215" {
                            vec![
                                json!({"dt": "20261217", "cur_prc": "1", "open_pric": "1", "high_pric": "1", "low_pric": "1", "trde_qty": "1", "trde_prica": "1000"}),
                                json!({"dt": "20261216", "cur_prc": "1", "open_pric": "1", "high_pric": "1", "low_pric": "1", "trde_qty": "1", "trde_prica": "1000"}),
                                json!({"dt": "20261215", "cur_prc": "1", "open_pric": "1", "high_pric": "1", "low_pric": "1", "trde_qty": "1", "trde_prica": "1000"}),
                            ]
                        } else {
                            Vec::new()
                        };
                        json!({"inds_dt_pole_qry": rows, "return_code": 0, "return_msg": "ok"})
                    }
                    "ka90010" => {
                        let date = body["date"].as_str().unwrap();
                        let rows = if date >= "20261215" {
                            vec![
                                json!({"cntr_tm": "20261217000000", "dfrt_trde_netprps": "100", "ndiffpro_trde_netprps": "200", "all_netprps": "300"}),
                                json!({"cntr_tm": "20261216000000", "dfrt_trde_netprps": "100", "ndiffpro_trde_netprps": "200", "all_netprps": "300"}),
                                json!({"cntr_tm": "20261215000000", "dfrt_trde_netprps": "100", "ndiffpro_trde_netprps": "200", "all_netprps": "300"}),
                            ]
                        } else {
                            Vec::new()
                        };
                        json!({"prm_trde_trnsn": rows, "return_code": 0, "return_msg": "ok"})
                    }
                    "ka10051" => {
                        let mrkt = body["mrkt_tp"].as_str().unwrap().to_owned();
                        let base_dt = body["base_dt"].as_str().unwrap().to_owned();
                        self.ka10051_calls.lock().unwrap().push((mrkt.clone(), base_dt.clone()));
                        let code = if mrkt == "1" { "101_AL" } else { "001_AL" };
                        let mut row = json!({
                            "inds_cd": code, "inds_nm": "종합", "cur_prc": "1", "flu_rt": "0",
                            "ind_netprps": "-10", "frgnr_netprps": "20", "orgn_netprps": "-10"
                        });
                        if base_dt != "20261215" {
                            let detail = json!({
                                "sc_netprps": "1", "invtrt_netprps": "2", "endw_netprps": "3", "samo_fund_netprps": "4",
                                "insrnc_netprps": "5", "bank_netprps": "6", "jnsinkm_netprps": "7", "natn_netprps": "8", "etc_corp_netprps": "9"
                            });
                            row.as_object_mut().unwrap().extend(detail.as_object().unwrap().clone());
                        }
                        json!({"inds_netprps": [row], "return_code": 0, "return_msg": "ok"})
                    }
                    other => panic!("unexpected api_id: {other}"),
                };
                Box::pin(async move { Ok(HttpResponse { status: 200, next_key: None, body: reply.to_string() }) })
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let path = ledger_path(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let legacy_row = r#"{"day":"2026-12-16","market":"kospi","investors":{"individual_eok":-10,"foreign_eok":20,"institution_eok":-10},"trade_value_eok":10.0}"#;
        std::fs::write(&path, format!("{legacy_row}\n")).unwrap();

        let fake = ScriptedKiwoom::default();
        let today = day(2026, 12, 18);
        let clock = Clock::fake(kst(today, 16, 25, 0));
        let rest = KiwoomRest::new(Arc::new(fake.clone()), KiwoomAuth::new(Secret::new("K".into()), Secret::new("S".into()), None), clock.clone());
        rest.set_access(Access::Open);
        let key = KeyName::parse("rest-01").unwrap();

        let job = FlowDaysJob::default();
        job.run(JobCall {
            observation_date: today,
            slice: Slice::WHOLE,
            peers: &[Broker::Kiwoom],
            period: std::time::Duration::from_secs(30),
            market: Market::Kiwoom(&rest),
            shared_dir: dir.path(),
            key: &key,
            clock: &clock,
            options: &Value::Null,
        })
        .await
        .unwrap();

        let (rows, errors) = read_records(&path).unwrap().unwrap();
        assert_eq!(errors, 0);
        let by_key: HashMap<(ApiMarket, KstDate), FlowInvestors> = rows.iter().filter_map(|r| r.investors.map(|inv| ((r.market, r.day.0), inv))).collect();
        assert_eq!(by_key.len(), 6);
        assert!(by_key[&(ApiMarket::Kospi, day(2026, 12, 17))].detail().is_some(), "새 날에 세부가 쌓인다");
        assert!(by_key[&(ApiMarket::Kospi, day(2026, 12, 16))].detail().is_some(), "세부 없이 이미 쌓인 줄이 다시 채워진다");
        assert_eq!(by_key[&(ApiMarket::Kospi, day(2026, 12, 15))].institution_detail, FlowDetail::Unavailable, "세부를 주지 않은 날은 Unavailable로 남는다");
        assert_eq!(by_key[&(ApiMarket::Kosdaq, day(2026, 12, 15))].institution_detail, FlowDetail::Unavailable);

        fake.ka10051_calls.lock().unwrap().clear();
        let restarted = FlowDaysJob::default();
        restarted
            .run(JobCall {
                observation_date: today,
                slice: Slice::WHOLE,
                peers: &[Broker::Kiwoom],
                period: std::time::Duration::from_secs(30),
                market: Market::Kiwoom(&rest),
                shared_dir: dir.path(),
                key: &key,
                clock: &clock,
                options: &Value::Null,
            })
            .await
            .unwrap();
        assert!(fake.ka10051_calls.lock().unwrap().is_empty(), "세부를 주지 않은 날과 채운 날을 다시 부르지 않는다");
    }
}
