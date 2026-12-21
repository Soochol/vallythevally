use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use domain::{KstDate, KstTime};
use tokio::io::AsyncWriteExt;

use super::session::{FUTURES_OPENS, FUTURES_TRADING_ENDS, SAMPLE_INTERVAL_SECS, observation_day};
use crate::api::Market;
use crate::market_source::{GenerationTicket, IndexFutures, SourceGeneration};
use crate::shared_data::{DaySamples, filter_market_samples, sample_day_of_file};

pub use crate::shared_data::{Sample, SampleValue};

fn same_kind(a: &SampleValue, b: &SampleValue) -> bool {
    match (a, b) {
        (SampleValue::Futures { index: left, .. }, SampleValue::Futures { index: right, .. })
        | (SampleValue::FuturesPrice { index: left, .. }, SampleValue::FuturesPrice { index: right, .. }) => left == right,
        _ => std::mem::discriminant(a) == std::mem::discriminant(b),
    }
}

#[derive(Default)]
struct Today {
    dir: Option<PathBuf>,
    day: Option<KstDate>,
    samples: Vec<Sample>,
    previous: Option<DaySamples>,
    confirmed_futures: Vec<IndexFutures>,
}

#[derive(Default)]
pub struct SampleBook {
    today: Mutex<Today>,
    roll_over_lock: tokio::sync::Mutex<()>,
    generation: SourceGeneration,
}

const FILE_SUFFIX: &str = ".jsonl";

fn file_name(day: KstDate) -> String {
    format!("{}{FILE_SUFFIX}", day.yyyymmdd())
}

enum PruneOutcome {
    UnreadableDir,
    Empty,
    Kept(DaySamples),
}

impl SampleBook {
    pub fn with_generation(generation: SourceGeneration) -> SampleBook {
        SampleBook { today: Mutex::default(), roll_over_lock: tokio::sync::Mutex::new(()), generation }
    }

    pub fn ticket(&self) -> GenerationTicket {
        self.generation.ticket()
    }

    pub async fn open(&self, dir: PathBuf, now: KstTime) {
        if let Err(e) = tokio::fs::create_dir_all(&dir).await {
            tracing::error!(path = %dir.display(), error = %e, "시장 표본 폴더를 만들 수 없어 표본을 메모리에만 둡니다");
        } else {
            self.today.lock().expect("표본 잠금").dir = Some(dir);
        }
        self.roll_over(now).await;
    }

    pub async fn roll_over(&self, now: KstTime) {
        let day = observation_day(now);
        if self.today.lock().expect("표본 잠금").day == Some(day) {
            return;
        }
        let _guard = self.roll_over_lock.lock().await;
        let dir = {
            let mut today = self.today.lock().expect("표본 잠금");
            if today.day == Some(day) {
                return;
            }
            if let Some(old_day) = today.day
                && old_day < day
                && !today.samples.is_empty()
            {
                today.previous = Some(DaySamples { day: old_day, samples: std::mem::take(&mut today.samples) });
            } else {
                today.samples.clear();
            }
            if today.previous.as_ref().is_some_and(|prev| prev.day >= day) {
                today.previous = None;
            }
            today.day = Some(day);
            today.confirmed_futures.clear();
            today.dir.clone()
        };
        let Some(dir) = dir else { return };
        let pruned = prune_days_before(&dir, day).await;
        let loaded = read_day(&dir, day).await;
        let mut today = self.today.lock().expect("표본 잠금");
        if today.day == Some(day) {
            today.samples = loaded;
            match pruned {
                PruneOutcome::Kept(previous) => today.previous = Some(previous),
                PruneOutcome::Empty => today.previous = None,
                PruneOutcome::UnreadableDir => {}
            }
        }
    }

    pub async fn record(&self, now: KstTime, sample: Sample, started: GenerationTicket) {
        self.roll_over(now).await;
        let (dir, day) = {
            let mut today = self.today.lock().expect("표본 잠금");
            if !self.generation.is_current(started) {
                tracing::info!(market = ?sample.market, "받는 증권사가 바뀌기 전에 시작한 장중 표본이라 쌓지 않습니다");
                return;
            }
            if today.samples.iter().any(|s| s.at == sample.at && s.market == sample.market && same_kind(&s.value, &sample.value)) {
                return;
            }
            today.samples.push(sample.clone());
            (today.dir.clone(), today.day)
        };
        let (Some(dir), Some(day)) = (dir, day) else { return };
        if let Err(e) = append(&dir, day, &sample).await {
            tracing::error!(path = %dir.display(), error = %e, "시장 표본을 파일에 쓰지 못했습니다. 메모리에는 남아 있습니다");
        }
    }

    pub async fn upsert(&self, now: KstTime, sample: Sample, started: GenerationTicket) {
        self.roll_over(now).await;
        let (dir, day) = {
            let mut today = self.today.lock().expect("표본 잠금");
            if !self.generation.is_current(started) {
                tracing::info!(market = ?sample.market, "받는 증권사가 바뀌기 전에 시작한 장중 표본이라 쌓지 않습니다");
                return;
            }
            if let Some(existing) = today
                .samples
                .iter_mut()
                .find(|s| s.at == sample.at && s.market == sample.market && same_kind(&s.value, &sample.value))
            {
                *existing = sample.clone();
            } else {
                today.samples.push(sample.clone());
            }
            (today.dir.clone(), today.day)
        };
        let (Some(dir), Some(day)) = (dir, day) else { return };
        if let Err(e) = append(&dir, day, &sample).await {
            tracing::error!(path = %dir.display(), error = %e, "시장 표본을 파일에 쓰지 못했습니다. 메모리에는 남아 있습니다");
        }
    }

    pub fn samples(&self, now: KstTime, market: Market) -> Vec<Sample> {
        let today = self.today.lock().expect("표본 잠금");
        if today.day != Some(observation_day(now)) {
            return Vec::new();
        }
        filter_market_samples(&today.samples, market)
    }

    pub fn previous_samples(&self, now: KstTime, market: Market) -> Option<(KstDate, Vec<Sample>)> {
        let today_day = observation_day(now);
        let today = self.today.lock().expect("표본 잠금");
        let candidates = [
            today.day.filter(|day| *day < today_day).map(|day| (day, today.samples.as_slice())),
            today.previous.as_ref().filter(|prev| prev.day < today_day).map(|prev| (prev.day, prev.samples.as_slice())),
        ];
        for (day, samples) in candidates.into_iter().flatten() {
            let filtered = filter_market_samples(samples, market);
            if !filtered.is_empty() {
                return Some((day, filtered));
            }
        }
        None
    }

    pub fn latest_futures(&self, now: KstTime, index: IndexFutures) -> Option<Sample> {
        let today = self.today.lock().expect("표본 잠금");
        if today.day != Some(observation_day(now)) {
            return None;
        }
        today
            .samples
            .iter()
            .filter(|s| matches!(s.value, SampleValue::Futures { index: found, .. } if found == index))
            .max_by_key(|s| s.at)
            .cloned()
    }

    pub fn has_futures_price_at(&self, now: KstTime, index: IndexFutures, mark: KstTime) -> bool {
        let today = self.today.lock().expect("표본 잠금");
        today.day == Some(observation_day(now))
            && today.samples.iter().any(|s| {
                s.at == mark.unix()
                    && matches!(s.value, SampleValue::FuturesPrice { index: found, .. } if found == index)
            })
    }

    pub fn missing_futures_price_minutes(&self, now: KstTime, index: IndexFutures, from: KstTime, up_to: KstTime) -> Vec<KstTime> {
        if from > up_to {
            return Vec::new();
        }
        let recorded: HashSet<i64> = {
            let today = self.today.lock().expect("표본 잠금");
            if today.day == Some(observation_day(now)) {
                today
                    .samples
                    .iter()
                    .filter(|s| matches!(s.value, SampleValue::FuturesPrice { index: found, .. } if found == index))
                    .map(|s| s.at)
                    .collect()
            } else {
                HashSet::new()
            }
        };
        let mut missing = Vec::new();
        let mut at = from.unix();
        let end = up_to.unix();
        while at <= end {
            if !recorded.contains(&at) {
                missing.push(KstTime::from_unix(at));
            }
            at += SAMPLE_INTERVAL_SECS;
        }
        missing
    }

    pub fn latest_futures_price_base(&self, now: KstTime, index: IndexFutures) -> Option<f64> {
        let today = self.today.lock().expect("표본 잠금");
        if today.day != Some(observation_day(now)) {
            return None;
        }
        today
            .samples
            .iter()
            .filter_map(|s| match s.value {
                SampleValue::FuturesPrice { index: found, base_price, .. }
                    if found == index && (FUTURES_OPENS..=FUTURES_TRADING_ENDS).contains(&KstTime::from_unix(s.at).kst_time_of_day()) =>
                {
                    Some(((s.at, s.received_at), base_price))
                }
                _ => None,
            })
            .max_by_key(|(order, _)| *order)
            .map(|(_, base_price)| base_price)
    }

    pub fn futures_day_confirmed(&self, day: KstDate, index: IndexFutures) -> bool {
        let today = self.today.lock().expect("표본 잠금");
        today.day == Some(day) && today.confirmed_futures.contains(&index)
    }

    pub fn mark_futures_day_confirmed(&self, day: KstDate, index: IndexFutures) {
        let mut today = self.today.lock().expect("표본 잠금");
        if today.day == Some(day) && !today.confirmed_futures.contains(&index) {
            today.confirmed_futures.push(index);
        }
    }
}

async fn prune_days_before(dir: &Path, day: KstDate) -> PruneOutcome {
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(e) => {
            tracing::error!(path = %dir.display(), error = %e, "시장 표본 폴더를 읽지 못해 지난날 표본을 정리하지 못했습니다");
            return PruneOutcome::UnreadableDir;
        }
    };
    let mut past = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let Some(old) = entry.file_name().to_str().and_then(sample_day_of_file).filter(|old| *old < day) else { continue };
        past.push((old, entry.path()));
    }
    past.sort_by(|(left, _), (right, _)| right.cmp(left));

    let mut kept: Option<DaySamples> = None;
    for (old, path) in past {
        if kept.is_none() {
            match tokio::fs::read_to_string(&path).await {
                Ok(text) => {
                    let samples = parse_samples(&text);
                    if !samples.is_empty() {
                        kept = Some(DaySamples { day: old, samples });
                        continue;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => {
                    tracing::error!(path = %path.display(), error = %e, "지난날 시장 표본을 읽지 못해 그대로 둡니다");
                    continue;
                }
            }
        }
        if let Err(e) = tokio::fs::remove_file(&path).await {
            tracing::error!(path = %path.display(), error = %e, "지난날 시장 표본을 지우지 못했습니다");
        } else {
            tracing::info!(day = %old, "지난날 시장 표본을 지웠습니다");
        }
    }
    match kept {
        Some(previous) => PruneOutcome::Kept(previous),
        None => PruneOutcome::Empty,
    }
}

fn parse_samples(text: &str) -> Vec<Sample> {
    let mut samples = Vec::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        match serde_json::from_str::<Sample>(line) {
            Ok(sample) => samples.push(sample),
            Err(e) => tracing::warn!(error = %e, "읽을 수 없는 표본 줄을 건너뜁니다(쓰다 끊긴 줄일 수 있습니다)"),
        }
    }
    samples
}

async fn read_day(dir: &Path, day: KstDate) -> Vec<Sample> {
    let text = match tokio::fs::read_to_string(dir.join(file_name(day))).await {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(e) => {
            tracing::error!(path = %dir.display(), error = %e, "그날 시장 표본을 읽지 못해 비어 있는 것으로 시작합니다");
            return Vec::new();
        }
    };
    if !text.is_empty() && !text.ends_with('\n') && let Err(e) = terminate_line(dir, day).await {
        tracing::error!(path = %dir.display(), error = %e, "끊긴 마지막 줄을 닫지 못했습니다");
    }
    parse_samples(&text)
}

async fn terminate_line(dir: &Path, day: KstDate) -> std::io::Result<()> {
    let mut file = tokio::fs::OpenOptions::new().append(true).open(dir.join(file_name(day))).await?;
    file.write_all(b"\n").await?;
    file.flush().await
}

async fn append(dir: &Path, day: KstDate, sample: &Sample) -> std::io::Result<()> {
    let mut line = serde_json::to_string(sample).map_err(std::io::Error::other)?;
    line.push('\n');
    let mut file = tokio::fs::OpenOptions::new().create(true).append(true).open(dir.join(file_name(day))).await?;
    file.write_all(line.as_bytes()).await?;
    file.flush().await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::api::market_overview::MarketInstitutionDetailEok;

    #[test]
    fn a_program_line_keeps_the_split_columns_when_the_source_has_them_and_drops_them_when_it_has_not() {
        let line = |value: SampleValue| serde_json::to_value(Sample { at: 60, received_at: 61, market: Market::Kospi, value }).unwrap();
        assert_eq!(
            line(SampleValue::Program { arbitrage_million_won: Some(25_634), non_arbitrage_million_won: Some(-528_475), total_million_won: -502_841 })["value"],
            json!({"kind": "program", "arbitrage_million_won": 25_634, "non_arbitrage_million_won": -528_475, "total_million_won": -502_841})
        );
        assert_eq!(line(SampleValue::Program { arbitrage_million_won: None, non_arbitrage_million_won: None, total_million_won: 7 })["value"], json!({"kind": "program", "total_million_won": 7}));
        let old: Sample = serde_json::from_str(r#"{"at":60,"received_at":61,"market":"kospi","value":{"kind":"program","arbitrage_million_won":1,"non_arbitrage_million_won":2,"total_million_won":3}}"#).unwrap();
        assert_eq!(old.value, SampleValue::Program { arbitrage_million_won: Some(1), non_arbitrage_million_won: Some(2), total_million_won: 3 });
        let split_less: Sample = serde_json::from_str(r#"{"at":60,"received_at":61,"market":"kospi","value":{"kind":"program","total_million_won":3}}"#).unwrap();
        assert_eq!(split_less.value, SampleValue::Program { arbitrage_million_won: None, non_arbitrage_million_won: None, total_million_won: 3 });
    }

    #[test]
    fn futures_line_roundtrips_with_and_without_contracts_and_keeps_legacy_lines_readable() {
        let with_contracts = Sample {
            at: 120,
            received_at: 121,
            market: Market::Kospi,
            value: SampleValue::Futures {
                index: IndexFutures::Kospi200,
                individual_million_won: -243_000,
                foreign_million_won: 385_000,
                institution_million_won: -142_000,
                individual_contracts: Some(-2271),
                foreign_contracts: Some(3598),
                institution_contracts: Some(-1327),
            },
        };
        let encoded = serde_json::to_string(&with_contracts).unwrap();
        let decoded: Sample = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, with_contracts);
        assert_eq!(serde_json::to_value(&with_contracts).unwrap()["value"]["kind"], json!("futures"));

        let without_contracts = Sample {
            at: 180,
            received_at: 181,
            market: Market::Kospi,
            value: SampleValue::Futures {
                index: IndexFutures::Kospi200,
                individual_million_won: -100,
                foreign_million_won: 200,
                institution_million_won: -100,
                individual_contracts: None,
                foreign_contracts: None,
                institution_contracts: None,
            },
        };
        let value = serde_json::to_value(&without_contracts).unwrap();
        assert!(value["value"].get("individual_contracts").is_none());
        assert!(value["value"].get("foreign_contracts").is_none());
        assert!(value["value"].get("institution_contracts").is_none());
        let decoded_without: Sample = serde_json::from_value(value).unwrap();
        assert_eq!(decoded_without, without_contracts);

        let legacy_investors: Sample = serde_json::from_str(r#"{"at":60,"received_at":61,"market":"kospi","value":{"kind":"investors","individual_eok":-10,"foreign_eok":20,"institution_eok":-10}}"#).unwrap();
        assert_eq!(legacy_investors.value, SampleValue::Investors { individual_eok: -10, foreign_eok: 20, institution_eok: -10, institution_detail: None });
        assert!(serde_json::to_value(&legacy_investors).unwrap()["value"].get("institution_detail").is_none());

        let detail = MarketInstitutionDetailEok {
            financial_investment: 1,
            investment_trust: -2,
            pension_fund: 3,
            private_fund: -4,
            insurance: 5,
            bank: -6,
            other_financial: 7,
            state: -8,
            other_corporation: 9,
        };
        let detailed = Sample { at: 60, received_at: 61, market: Market::Kospi, value: SampleValue::Investors { individual_eok: -10, foreign_eok: 20, institution_eok: -10, institution_detail: Some(detail) } };
        let encoded = serde_json::to_string(&detailed).unwrap();
        assert_eq!(serde_json::from_str::<Sample>(&encoded).unwrap(), detailed);
        assert_eq!(serde_json::to_value(&detailed).unwrap()["value"]["institution_detail"]["financialInvestment"], json!(1));

        let legacy_program: Sample = serde_json::from_str(r#"{"at":60,"received_at":61,"market":"kospi","value":{"kind":"program","total_million_won":5}}"#).unwrap();
        assert_eq!(legacy_program.value, SampleValue::Program { arbitrage_million_won: None, non_arbitrage_million_won: None, total_million_won: 5 });
    }

    #[tokio::test]
    async fn sample_book_deduplicates_same_kind_investors_and_keeps_distinct_futures_indices() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let now = KstTime::from_kst_civil(day, domain::TimeOfDay::hms(10, 0, 0).unwrap());
        let at = now.unix();
        let book = SampleBook::default();
        let ticket = book.ticket();

        let investors = |foreign_eok: i64| Sample {
            at,
            received_at: at,
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 0, institution_detail: None },
        };
        book.record(now, investors(10), ticket).await;
        book.record(now, investors(99), ticket).await;

        let futures = |index| Sample {
            at,
            received_at: at,
            market: Market::Kospi,
            value: SampleValue::Futures {
                index,
                individual_million_won: -1,
                foreign_million_won: 2,
                institution_million_won: -1,
                individual_contracts: None,
                foreign_contracts: None,
                institution_contracts: None,
            },
        };
        book.record(now, futures(IndexFutures::Kospi200), ticket).await;
        book.record(now, futures(IndexFutures::Kosdaq150), ticket).await;

        let saved = book.samples(now, Market::Kospi);
        assert_eq!(saved.len(), 3);
        assert_eq!(saved[0], investors(10));
        assert!(saved.iter().any(|s| matches!(s.value, SampleValue::Futures { index: IndexFutures::Kospi200, .. })));
        assert!(saved.iter().any(|s| matches!(s.value, SampleValue::Futures { index: IndexFutures::Kosdaq150, .. })));
    }

    #[tokio::test]
    async fn roll_over_keeps_only_the_newest_non_empty_previous_trading_day_across_holidays() {
        let dir = tempfile::tempdir().unwrap();
        let make_time = |y, m, d, h, min| {
            KstTime::from_kst_civil(KstDate::new(y, m, d).unwrap(), domain::TimeOfDay::hms(h, min, 0).unwrap())
        };
        let sample_at = |at: i64, foreign_eok: i64| Sample {
            at,
            received_at: at,
            market: Market::Kospi,
            value: SampleValue::Investors { individual_eok: -foreign_eok, foreign_eok, institution_eok: 0, institution_detail: None },
        };
        let thu_sample = sample_at(make_time(2026, 11, 5, 15, 20).unix(), 100);
        let fri_sample = sample_at(make_time(2026, 11, 6, 15, 20).unix(), 200);
        std::fs::write(dir.path().join("20261105.jsonl"), format!("{}\n", serde_json::to_string(&thu_sample).unwrap())).unwrap();
        std::fs::write(dir.path().join("20261106.jsonl"), format!("{}\n", serde_json::to_string(&fri_sample).unwrap())).unwrap();
        std::fs::write(dir.path().join("20261107.jsonl"), "{}\n").unwrap();
        std::fs::write(dir.path().join("memo.txt"), "keep").unwrap();

        let book = SampleBook::default();
        let sat_0800 = make_time(2026, 11, 7, 8, 0);
        book.open(dir.path().to_path_buf(), sat_0800).await;
        assert!(dir.path().join("20261106.jsonl").exists());
        assert!(!dir.path().join("20261105.jsonl").exists());
        assert!(dir.path().join("memo.txt").exists());

        let sun_0800 = make_time(2026, 11, 8, 8, 0);
        book.roll_over(sun_0800).await;
        assert!(dir.path().join("20261106.jsonl").exists());
        assert!(!dir.path().join("20261107.jsonl").exists());
        assert!(dir.path().join("memo.txt").exists());

        let mon_0745 = make_time(2026, 11, 9, 7, 45);
        book.roll_over(mon_0745).await;
        let mon_0905 = make_time(2026, 11, 9, 9, 5);
        let ticket = book.ticket();
        book.record(mon_0905, sample_at(mon_0905.unix(), 300), ticket).await;
        assert!(dir.path().join("20261106.jsonl").exists());
        assert!(dir.path().join("20261109.jsonl").exists());
        let mut names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, vec!["20261106.jsonl", "20261109.jsonl", "memo.txt"]);

        let tue_0745 = make_time(2026, 11, 10, 7, 45);
        book.roll_over(tue_0745).await;
        assert!(dir.path().join("20261109.jsonl").exists());
        assert!(!dir.path().join("20261106.jsonl").exists());
        assert!(dir.path().join("memo.txt").exists());
    }

    #[tokio::test]
    async fn futures_price_line_roundtrips_and_deduplicates_per_index_without_colliding_with_futures_flow() {
        let with_optional = Sample {
            at: 120,
            received_at: 121,
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "101V6000".into(),
                contract_month: "202606".into(),
                price: 365.45,
                base_price: 362.10,
                basis: Some(0.42),
                open_interest: Some(312_450),
                volume: Some(128_900),
            },
        };
        let encoded = serde_json::to_string(&with_optional).unwrap();
        let decoded: Sample = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, with_optional);
        assert_eq!(serde_json::to_value(&with_optional).unwrap()["value"]["kind"], json!("futuresPrice"));

        let without_optional = Sample {
            at: 180,
            received_at: 181,
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "101V6000".into(),
                contract_month: "202606".into(),
                price: 366.0,
                base_price: 362.10,
                basis: None,
                open_interest: None,
                volume: None,
            },
        };
        let minimal_value = serde_json::to_value(&without_optional).unwrap();
        assert!(minimal_value["value"].get("basis").is_none());
        assert!(minimal_value["value"].get("open_interest").is_none());
        assert!(minimal_value["value"].get("volume").is_none());
        assert_eq!(serde_json::from_value::<Sample>(minimal_value).unwrap(), without_optional);

        let day = KstDate::new(2026, 11, 9).unwrap();
        let now = KstTime::from_kst_civil(day, domain::TimeOfDay::hms(10, 0, 0).unwrap());
        let at = now.unix();
        let book = SampleBook::default();
        let ticket = book.ticket();

        let price_sample = |index, price| Sample {
            at,
            received_at: at,
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index,
                contract_code: "101V6000".into(),
                contract_month: "202606".into(),
                price,
                base_price: 362.10,
                basis: None,
                open_interest: None,
                volume: None,
            },
        };
        let flow_sample = Sample {
            at,
            received_at: at,
            market: Market::Kospi,
            value: SampleValue::Futures {
                index: IndexFutures::Kospi200,
                individual_million_won: -1,
                foreign_million_won: 2,
                institution_million_won: -1,
                individual_contracts: None,
                foreign_contracts: None,
                institution_contracts: None,
            },
        };

        book.record(now, price_sample(IndexFutures::Kospi200, 365.45), ticket).await;
        book.record(now, price_sample(IndexFutures::Kospi200, 399.99), ticket).await;
        book.record(now, price_sample(IndexFutures::Kosdaq150, 1210.5), ticket).await;
        book.record(now, flow_sample.clone(), ticket).await;

        let saved = book.samples(now, Market::Kospi);
        assert_eq!(saved.len(), 3);
        assert_eq!(saved[0], price_sample(IndexFutures::Kospi200, 365.45));
        assert!(saved.contains(&price_sample(IndexFutures::Kosdaq150, 1210.5)));
        assert!(saved.contains(&flow_sample));
    }

    #[tokio::test]
    async fn missing_futures_price_minutes_and_latest_base_track_recorded_minutes_per_index() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let mark = |m| KstTime::from_kst_civil(day, domain::TimeOfDay::hms(8, m, 0).unwrap());
        let now = mark(49);
        let book = SampleBook::default();
        let ticket = book.ticket();

        assert!(!book.has_futures_price_at(now, IndexFutures::Kospi200, mark(45)));
        assert_eq!(book.latest_futures_price_base(now, IndexFutures::Kospi200), None);
        assert_eq!(
            book.missing_futures_price_minutes(now, IndexFutures::Kospi200, mark(45), mark(49)),
            vec![mark(45), mark(46), mark(47), mark(48), mark(49)]
        );

        let record = |m, index, base_price| Sample {
            at: mark(m).unix(),
            received_at: mark(m).unix(),
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: base_price + 1.0,
                base_price,
                basis: None,
                open_interest: None,
                volume: None,
            },
        };
        book.record(now, record(45, IndexFutures::Kospi200, 360.0), ticket).await;
        book.record(now, record(47, IndexFutures::Kospi200, 361.5), ticket).await;
        book.record(now, record(46, IndexFutures::Kosdaq150, 1200.0), ticket).await;

        assert!(book.has_futures_price_at(now, IndexFutures::Kospi200, mark(45)));
        assert!(!book.has_futures_price_at(now, IndexFutures::Kospi200, mark(46)));
        assert!(book.has_futures_price_at(now, IndexFutures::Kosdaq150, mark(46)));
        assert_eq!(
            book.missing_futures_price_minutes(now, IndexFutures::Kospi200, mark(45), mark(49)),
            vec![mark(46), mark(48), mark(49)]
        );
        assert_eq!(book.latest_futures_price_base(now, IndexFutures::Kospi200), Some(361.5));
        assert_eq!(book.latest_futures_price_base(now, IndexFutures::Kosdaq150), Some(1200.0));
    }

    #[tokio::test]
    async fn upsert_replaces_in_memory_entry_and_appends_jsonl_while_respecting_generation() {
        let dir = tempfile::tempdir().unwrap();
        let day = KstDate::new(2026, 11, 9).unwrap();
        let at_1800 = KstTime::from_kst_civil(day, domain::TimeOfDay::hms(18, 0, 0).unwrap());
        let generation = SourceGeneration::default();
        let book = SampleBook::with_generation(generation.clone());
        book.open(dir.path().to_path_buf(), at_1800).await;
        let ticket = book.ticket();

        let first = Sample {
            at: at_1800.unix(),
            received_at: at_1800.unix() + 5,
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: 563.5,
                base_price: 562.8,
                basis: None,
                open_interest: Some(310_000),
                volume: Some(1_000),
            },
        };
        let updated = Sample {
            at: at_1800.unix(),
            received_at: at_1800.unix() + 45,
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: 564.2,
                base_price: 562.8,
                basis: None,
                open_interest: Some(310_500),
                volume: Some(1_400),
            },
        };

        book.upsert(at_1800, first, ticket).await;
        book.upsert(at_1800, updated.clone(), ticket).await;

        let saved = book.samples(at_1800, Market::Kospi);
        assert_eq!(saved, vec![updated.clone()]);

        let text = std::fs::read_to_string(dir.path().join("20261109.jsonl")).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(serde_json::from_str::<Sample>(lines[1]).unwrap(), updated);

        generation.advance();
        let stale = Sample {
            at: at_1800.unix(),
            received_at: at_1800.unix() + 55,
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price: 999.0,
                base_price: 562.8,
                basis: None,
                open_interest: None,
                volume: None,
            },
        };
        book.upsert(at_1800, stale, ticket).await;
        assert_eq!(book.samples(at_1800, Market::Kospi), vec![updated]);
    }

    #[tokio::test]
    async fn latest_futures_price_base_ignores_night_samples() {
        let day = KstDate::new(2026, 11, 9).unwrap();
        let day_1545 = KstTime::from_kst_civil(day, domain::TimeOfDay::hms(15, 45, 0).unwrap());
        let night_1805 = KstTime::from_kst_civil(day, domain::TimeOfDay::hms(18, 5, 0).unwrap());
        let night_0030 = KstTime::from_kst_civil(day.add_days(1), domain::TimeOfDay::hms(0, 30, 0).unwrap());
        let book = SampleBook::default();
        let ticket = book.ticket();

        let make_sample = |at: KstTime, price: f64, base_price: f64| Sample {
            at: at.unix(),
            received_at: at.unix(),
            market: Market::Kospi,
            value: SampleValue::FuturesPrice {
                index: IndexFutures::Kospi200,
                contract_code: "A01612".into(),
                contract_month: "202612".into(),
                price,
                base_price,
                basis: None,
                open_interest: None,
                volume: None,
            },
        };

        book.upsert(night_1805, make_sample(night_1805, 564.0, 562.8), ticket).await;
        assert_eq!(book.latest_futures_price_base(night_1805, IndexFutures::Kospi200), None);

        book.record(day_1545, make_sample(day_1545, 563.1, 560.0), ticket).await;
        book.upsert(night_0030, make_sample(night_0030, 565.0, 562.8), ticket).await;
        assert_eq!(book.latest_futures_price_base(night_0030, IndexFutures::Kospi200), Some(560.0));
    }
}
