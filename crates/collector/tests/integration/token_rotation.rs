use std::path::Path;
use std::time::Duration;

use broker_io::instance::InstanceLock;
use broker_io::kiwoom::api::StockQuotes;
use broker_io::kiwoom::rest::{MergeScope, Priority};
use broker_io::kiwoom::token_file::{Saved, SavedToken, TokenFile};
use collector::keys::KeyRole;
use domain::{KstDate, KstTime, StockCode, Venue};
use market_time::kst;
use rest_pool::{LaneSpec, PoolSettings, RestPool};

use crate::supervise_day::{Config, Harness, TokenEnd, TokenLife, active_keys, app_key_of, expires_dt};

const KEYS: [&str; 3] = ["collect-01", "collect-02", "spare-01"];
const SAMPLE_SECS: i64 = 20;
const TOKEN_LATENCY: Duration = Duration::from_secs(2);
const DAY_SECS: i64 = 24 * 60 * 60;

fn day(date: u8) -> KstDate {
    KstDate::new(2026, 11, date).unwrap()
}

fn seed_token_files(root: &Path, born: KstTime) -> Vec<(String, String, KstTime)> {
    active_keys(root)
        .into_iter()
        .enumerate()
        .map(|(index, key)| {
            let born = born.plus_secs(30 * index as i64);
            let value = format!("FAKE-TOKEN-seed-{}", key.identity.name);
            let lock = InstanceLock::acquire(&key.lock_path).unwrap();
            let token = SavedToken { value: value.clone(), expires_dt: expires_dt(born.plus_secs(DAY_SECS)), issued_at: born.unix() };
            let saved = Saved { credential: Some(key.identity.app_key_hash), token: Some(token), last_request_at: born.unix(), ..Saved::default() };
            TokenFile::new(key.token_path, &lock).save(&saved).unwrap();
            (app_key_of(key.identity.name.as_str()), value, born)
        })
        .collect()
}

fn start_with_last_evening_tokens(config: Config) -> Harness {
    let mut seeded = Vec::new();
    let harness = Harness::start_with(config, |data| seeded = seed_token_files(data.parent().unwrap(), kst(day(19), 19, 56, 0)));
    for (app_key, value, born) in seeded {
        harness.kiwoom.tokens.lock().unwrap().born(&app_key, value, born);
    }
    *harness.kiwoom.token_latency.lock().unwrap() = TOKEN_LATENCY;
    harness
}

fn query_pool(harness: &Harness) -> RestPool {
    let specs = active_keys(harness.folder.path())
        .into_iter()
        .filter(|key| key.identity.role == KeyRole::Collecting)
        .map(|key| LaneSpec { name: key.identity.name.to_string(), token_path: key.token_path, credential: key.identity.app_key_hash })
        .collect();
    RestPool::new(specs, harness.kiwoom.clone(), harness.clock.clone(), PoolSettings::default())
}

struct Gap {
    from: KstTime,
    until: KstTime,
    error: String,
}

async fn sample_query_pool(harness: &Harness, pool: &RestPool, end: KstTime) -> Vec<Gap> {
    let request = StockQuotes::new(&[StockCode::parse("005930").unwrap()], Venue::Combined).unwrap();
    let mut gaps: Vec<Gap> = Vec::new();
    let mut at = harness.clock.now();
    while at < end {
        harness.until(at).await;
        pool.refresh_tokens();
        let next = at.plus_secs(SAMPLE_SECS);
        if let Err(error) = pool.call(&request, Priority::Screen, MergeScope::default()).await {
            match gaps.last_mut().filter(|gap| gap.until == at) {
                Some(gap) => gap.until = next,
                None => gaps.push(Gap { from: at, until: next, error: format!("{error:?}") }),
            }
        }
        at = next;
    }
    gaps
}

fn in_market_hours(time: KstTime) -> bool {
    (8 * 3600..20 * 3600).contains(&time.kst_time_of_day().secs())
}

fn name_of(app_key: &str) -> &str {
    KEYS.into_iter().find(|name| app_key_of(name) == app_key).unwrap()
}

fn market_hour_violations(lives: &[TokenLife], start: KstTime, end: KstTime) -> Vec<String> {
    let watched = |time: KstTime| time >= start && time < end && in_market_hours(time);
    let mut violations = Vec::new();
    for life in lives {
        let name = name_of(&life.app_key);
        if watched(life.born) {
            violations.push(format!("장중 발급: {name} {}", life.born));
        }
        if let Some((at, cause)) = life.ended.filter(|(at, _)| watched(*at)) {
            violations.push(format!("장중 {}: {name} {at}", if cause == TokenEnd::Revoked { "폐기" } else { "교체" }));
        }
        if watched(life.expires) && life.ended.is_none_or(|(at, _)| at >= life.expires) {
            violations.push(format!("장중 만료: {name} {}", life.expires));
        }
    }
    violations
}

fn round_violations(lives: &[TokenLife], rounds: &[KstTime], start: KstTime) -> Vec<String> {
    let mut violations = Vec::new();
    for &round in rounds {
        let inside = |time: KstTime| time >= round && time < round.plus_secs(600);
        let mut revoked: Vec<(KstTime, &str)> = lives.iter().filter_map(|life| life.ended.filter(|(at, cause)| *cause == TokenEnd::Revoked && inside(*at)).map(|(at, _)| (at, name_of(&life.app_key)))).collect();
        revoked.sort();
        let order: Vec<&str> = revoked.iter().map(|(_, name)| *name).collect();
        let spaced = revoked.iter().enumerate().all(|(index, (at, _))| (at.unix() - round.unix() - 30 * index as i64).abs() <= 1);
        let reissued = revoked.iter().all(|(at, name)| lives.iter().any(|life| name_of(&life.app_key) == *name && life.born >= *at && life.born.unix() - at.unix() <= 10));
        if order != KEYS || !spaced || !reissued {
            violations.push(format!("{round} 회차가 어긋남: 폐기 {revoked:?}"));
        }
    }
    let births = lives.iter().filter(|life| life.born >= start).count();
    if births != rounds.len() * KEYS.len() {
        violations.push(format!("새 토큰이 {births}번 생겼다(회차 {}번 × 키 {}개여야 한다)", rounds.len(), KEYS.len()));
    }
    violations
}

fn tokenless_overlaps(lives: &[TokenLife], start: KstTime, end: KstTime) -> Vec<String> {
    let spans: Vec<(&str, KstTime, KstTime)> = lives
        .iter()
        .map(|life| {
            let from = life.dead_from();
            let until = lives.iter().filter(|next| next.app_key == life.app_key && next.born >= from).map(|next| next.born).min().unwrap_or(end);
            (name_of(&life.app_key), from, until)
        })
        .filter(|(_, from, until)| *from >= start && *from < end && from < until)
        .collect();
    let mut violations = Vec::new();
    for (index, first) in spans.iter().enumerate() {
        for second in spans.iter().skip(index + 1) {
            if first.0 != second.0 && first.1 < second.2 && second.1 < first.2 {
                violations.push(format!("두 키가 함께 토큰 없음: {} {}~{}, {} {}~{}", first.0, first.1, first.2, second.0, second.1, second.2));
            }
        }
    }
    violations
}

#[tokio::test(start_paused = true)]
async fn the_query_pool_keeps_a_token_over_a_trading_day_a_weekend_and_the_next_trading_day() {
    let start = kst(day(20), 5, 0, 0);
    let end = kst(day(24), 5, 0, 0);
    let harness = start_with_last_evening_tokens(Config { start, seed_history: false, seed_today_raw: false, ..Config::default() });
    let pool = query_pool(&harness);
    let gaps = sample_query_pool(&harness, &pool, end).await;
    let lives = harness.kiwoom.tokens.lock().unwrap().lives.clone();
    let rounds: Vec<KstTime> = (20..=23).flat_map(|date| [kst(day(date), 6, 0, 0), kst(day(date), 20, 5, 0)]).collect();

    let gap_secs: i64 = gaps.iter().map(|gap| gap.until.unix() - gap.from.unix()).sum();
    let mut violations: Vec<String> = gaps.iter().map(|gap| format!("조회 공백: {}~{} ({}초, {})", gap.from, gap.until, gap.until.unix() - gap.from.unix(), gap.error)).collect();
    violations.extend(market_hour_violations(&lives, start, end));
    violations.extend(round_violations(&lives, &rounds, start));
    violations.extend(tokenless_overlaps(&lives, start, end));
    assert!(violations.is_empty(), "조회 차선이 모두 토큰 없음인 시간 {gap_secs}초, 위반 {}건\n{}", violations.len(), violations.join("\n"));
    harness.finish().await;
}
