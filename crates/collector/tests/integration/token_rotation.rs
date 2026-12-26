use std::path::Path;
use std::time::Duration;

use broker_io::instance::InstanceLock;
use broker_io::kiwoom::api::StockQuotes;
use broker_io::kiwoom::rest::{MergeScope, Priority};
use broker_io::kiwoom::error::CodeKey;
use broker_io::kiwoom::token_file::{Saved, SavedAuthBlock, SavedToken, TokenFile, credential_id};
use broker_io::kiwoom::token_watch::{TokenChange, TokenFileWatch};
use collector::keys::KeyRole;
use domain::{KstDate, KstTime, StockCode, Venue};
use market_time::kst;
use rest_pool::{LaneSpec, PoolSettings, RestPool};

use crate::supervise_day::{Config, Harness, Outage, TokenEnd, TokenLife, active_keys, app_key_of, expires_dt};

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
    let start = kst(day(20), 6, 0, 0);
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

#[derive(Clone, Copy)]
struct SeedKey {
    born: KstTime,
    requested: KstTime,
    revoked: bool,
    halted: bool,
}

impl SeedKey {
    fn born(at: KstTime) -> SeedKey {
        SeedKey { born: at, requested: at, revoked: false, halted: false }
    }
}

fn seed_value(name: &str) -> String {
    format!("FAKE-TOKEN-seed-{name}")
}

fn saturday(hour: u32, minute: u32, second: u32) -> KstTime {
    kst(day(21), hour, minute, second)
}

fn friday_evening() -> KstTime {
    kst(day(20), 20, 5, 0)
}

fn start_day_off(start: KstTime, outages: Vec<Outage>, seed: impl Fn(&str) -> SeedKey) -> Harness {
    let config = Config { start, outages, seed_history: false, seed_today_raw: false, ..Config::default() };
    let harness = Harness::start_with(config, |data| {
        for key in active_keys(data.parent().unwrap()) {
            let name = key.identity.name.to_string();
            let seeded = seed(&name);
            let lock = InstanceLock::acquire(&key.lock_path).unwrap();
            let token = (!seeded.revoked).then(|| SavedToken { value: seed_value(&name), expires_dt: expires_dt(seeded.born.plus_secs(DAY_SECS)), issued_at: seeded.born.unix() });
            let auth_block = seeded.halted.then(|| SavedAuthBlock { detail: CodeKey::Rest(8050), credential: Some(key.identity.app_key_hash.clone()), at: seeded.born.unix() });
            let saved = Saved { credential: Some(key.identity.app_key_hash), token, last_request_at: seeded.requested.unix(), auth_block, ..Saved::default() };
            TokenFile::new(key.token_path, &lock).save(&saved).unwrap();
        }
    });
    let mut book = harness.kiwoom.tokens.lock().unwrap();
    for name in KEYS {
        let seeded = seed(name);
        book.born(&app_key_of(name), seed_value(name), seeded.born);
        if seeded.revoked {
            book.lives.last_mut().unwrap().ended = Some((seeded.born.plus_secs(1), TokenEnd::Revoked));
        }
    }
    drop(book);
    harness
}

fn file_token(harness: &Harness, name: &str) -> Option<String> {
    let key = active_keys(harness.folder.path()).into_iter().find(|key| key.identity.name.as_str() == name).unwrap();
    let mut watch = TokenFileWatch::new(key.token_path, credential_id(key.app_key.expose()));
    match watch.poll().unwrap() {
        TokenChange::Replaced(token) => token.map(|token| token.value.expose().clone()),
        TokenChange::Unchanged => unreachable!("처음 읽는다"),
    }
}

fn revoked_names(harness: &Harness) -> Vec<String> {
    let lives = harness.kiwoom.tokens.lock().unwrap().lives.clone();
    let mut revoked: Vec<(KstTime, String)> = lives.iter().filter_map(|life| life.ended.filter(|(_, cause)| *cause == TokenEnd::Revoked).map(|(at, _)| (at, name_of(&life.app_key).to_owned()))).collect();
    revoked.sort();
    revoked.into_iter().map(|(_, name)| name).collect()
}

fn rotation_alerts(harness: &Harness) -> Vec<String> {
    harness.status_now().alerts.into_iter().map(|alert| alert.message).filter(|message| message.starts_with("토큰 재발급")).collect()
}

fn gaps_between(times: &[KstTime]) -> Vec<i64> {
    times.windows(2).map(|pair| pair[1].unix() - pair[0].unix()).collect()
}

#[tokio::test(start_paused = true)]
async fn a_failed_revoke_reissues_that_key_alerts_once_and_leaves_the_other_keys_alone() {
    let outage = Outage { api: "au10002", from: saturday(6, 0, 0), until: saturday(6, 1, 0) };
    let harness = start_day_off(saturday(6, 0, 0), vec![outage], |_| SeedKey::born(friday_evening()));
    harness.until(saturday(8, 0, 0)).await;
    assert_eq!((harness.recorder.count("au10002"), harness.recorder.count("au10001")), (1, 1));
    let alerts = rotation_alerts(&harness);
    assert_eq!(alerts.len(), 1, "{alerts:?}");
    assert!(alerts[0].starts_with("토큰 재발급 collect-01(06:00 회차): 토큰을 폐기하지 못했습니다"), "{alerts:?}");
    assert_eq!(file_token(&harness, "collect-01"), Some(seed_value("collect-01")), "키움이 폐기를 못 받았으면 같은 토큰이 돌아온다");
    assert_eq!(file_token(&harness, "collect-02"), Some(seed_value("collect-02")));
    assert_eq!(file_token(&harness, "spare-01"), Some(seed_value("spare-01")));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_issue_after_a_revoke_is_retried_after_the_issue_interval_without_revoking_again() {
    let outage = Outage { api: "au10001", from: saturday(6, 0, 0), until: saturday(6, 5, 0) };
    let harness = start_day_off(saturday(6, 0, 0), vec![outage], |_| SeedKey::born(friday_evening()));
    harness.until(saturday(8, 0, 0)).await;
    assert_eq!(revoked_names(&harness), ["collect-01"]);
    assert_eq!(harness.recorder.count("au10002"), 1);
    let issues = harness.recorder.times_of("au10001");
    assert_eq!(issues.len(), 2, "{issues:?}");
    assert!((600..=661).contains(&gaps_between(&issues)[0]), "{issues:?}");
    let alerts = rotation_alerts(&harness);
    assert_eq!(alerts.len(), 1, "{alerts:?}");
    assert!(alerts[0].starts_with("토큰 재발급 collect-01(06:00 회차): 토큰을 받지 못했습니다"), "{alerts:?}");
    let token = file_token(&harness, "collect-01").expect("되살린 토큰");
    assert_ne!(token, seed_value("collect-01"));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_kiwoom_outage_costs_one_key_its_token_until_kiwoom_answers_again() {
    let outages = ["au10001", "au10002"].map(|api| Outage { api, from: saturday(6, 0, 0), until: saturday(6, 25, 0) }).to_vec();
    let harness = start_day_off(saturday(6, 0, 0), outages, |_| SeedKey::born(friday_evening()));
    harness.until(saturday(6, 15, 0)).await;
    assert_eq!(file_token(&harness, "collect-01"), None);
    assert_eq!(file_token(&harness, "collect-02"), Some(seed_value("collect-02")));
    assert_eq!(file_token(&harness, "spare-01"), Some(seed_value("spare-01")));
    harness.until(saturday(8, 0, 0)).await;
    assert_eq!(harness.recorder.count("au10002"), 1, "되살릴 때는 폐기하지 않는다");
    let issues = harness.recorder.times_of("au10001");
    assert_eq!(issues.len(), 4, "{issues:?}");
    assert!(gaps_between(&issues).iter().all(|gap| (600..=661).contains(gap)), "{issues:?}");
    assert_eq!(rotation_alerts(&harness).len(), 1, "{:?}", rotation_alerts(&harness));
    assert!(file_token(&harness, "collect-01").is_some());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_restart_after_a_revoke_without_an_issue_gives_that_key_a_token_first_and_never_uses_the_old_one() {
    let harness = start_day_off(saturday(6, 0, 30), Vec::new(), |name| SeedKey { revoked: name == "collect-02", ..SeedKey::born(friday_evening()) });
    harness.until(saturday(6, 5, 0)).await;
    assert_eq!(harness.kiwoom.tokens.lock().unwrap().lives[3].app_key, app_key_of("collect-02"), "토큰이 없는 키가 먼저다");
    assert_eq!(revoked_names(&harness), ["collect-02", "collect-01", "spare-01"]);
    assert_eq!((harness.recorder.count("au10002"), harness.recorder.count("au10001")), (2, 3), "토큰이 없는 키는 폐기 요청 없이 발급만 받는다");
    let token = file_token(&harness, "collect-02").expect("새 토큰");
    assert_ne!(token, seed_value("collect-02"));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_restart_in_the_daytime_gives_a_tokenless_key_a_token_and_touches_no_other_key() {
    let harness = start_day_off(saturday(12, 0, 0), Vec::new(), |name| SeedKey { revoked: name == "collect-02", ..SeedKey::born(friday_evening()) });
    harness.until(saturday(12, 5, 0)).await;
    assert_eq!((harness.recorder.count("au10002"), harness.recorder.count("au10001")), (0, 1));
    assert!(file_token(&harness, "collect-02").is_some_and(|token| token != seed_value("collect-02")));
    assert!(rotation_alerts(&harness).is_empty());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_key_near_its_expiry_outside_a_round_never_waits_for_a_token_even_if_kiwoom_repeats_live_ones() {
    let harness = start_day_off(saturday(12, 0, 0), Vec::new(), |_| SeedKey::born(kst(day(20), 12, 5, 0)));
    harness.kiwoom.tokens.lock().unwrap().same_token_above_secs = 0;
    harness.until(saturday(12, 10, 0)).await;
    assert_eq!(revoked_names(&harness), KEYS);
    assert_eq!(harness.recorder.count("au10001"), 3);
    for name in KEYS {
        assert!(file_token(&harness, name).is_some_and(|token| token != seed_value(name)), "{name}");
    }
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_after_the_morning_round_began_runs_it_at_once() {
    let harness = start_day_off(saturday(6, 30, 0), Vec::new(), |_| SeedKey::born(friday_evening()));
    harness.until(saturday(6, 35, 0)).await;
    assert_eq!(revoked_names(&harness), KEYS);
    let issues = harness.recorder.times_of("au10001");
    assert_eq!(issues.len(), 3, "{issues:?}");
    assert!(issues[0] < saturday(6, 30, 2), "{issues:?}");
    assert_eq!(gaps_between(&issues), [30, 30]);
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_restart_inside_a_round_does_not_rotate_the_keys_that_are_done() {
    let harness = start_day_off(saturday(6, 1, 0), Vec::new(), |name| SeedKey::born(if name == "collect-01" { saturday(6, 0, 1) } else { friday_evening() }));
    harness.until(saturday(8, 0, 0)).await;
    assert_eq!(revoked_names(&harness), ["collect-02", "spare-01"]);
    assert_eq!(harness.recorder.count("au10001"), 2);
    assert_eq!(file_token(&harness, "collect-01"), Some(seed_value("collect-01")));
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_daemon_started_after_the_morning_round_closed_runs_no_late_round() {
    for start in [saturday(7, 21, 0), saturday(8, 0, 0)] {
        let harness = start_day_off(start, Vec::new(), |_| SeedKey::born(friday_evening()));
        harness.until(saturday(19, 50, 0)).await;
        assert_eq!((harness.recorder.count("au10002"), harness.recorder.count("au10001")), (0, 0), "{start}");
        harness.finish().await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_key_inside_its_issue_interval_keeps_its_token_until_it_can_be_issued_again() {
    let harness = start_day_off(saturday(6, 0, 0), Vec::new(), |name| {
        let seeded = SeedKey::born(friday_evening());
        if name == "collect-01" { SeedKey { requested: saturday(5, 55, 0), ..seeded } } else { seeded }
    });
    harness.until(saturday(6, 4, 50)).await;
    assert_eq!((harness.recorder.count("au10002"), harness.recorder.count("au10001")), (0, 0));
    assert_eq!(file_token(&harness, "collect-01"), Some(seed_value("collect-01")));
    harness.until(saturday(6, 7, 0)).await;
    assert_eq!(revoked_names(&harness), KEYS);
    let revokes = harness.recorder.times_of("au10002");
    assert!(revokes[0] >= saturday(6, 5, 0), "{revokes:?}");
    assert!(rotation_alerts(&harness).is_empty());
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_halted_key_is_alerted_and_skipped_while_the_other_keys_are_rotated() {
    let harness = start_day_off(saturday(6, 0, 0), Vec::new(), |name| SeedKey { halted: name == "collect-01", ..SeedKey::born(friday_evening()) });
    harness.until(saturday(8, 0, 0)).await;
    assert_eq!(revoked_names(&harness), ["collect-02", "spare-01"]);
    assert_eq!(harness.recorder.count("au10001"), 2);
    let alerts = rotation_alerts(&harness);
    assert_eq!(alerts.len(), 1, "{alerts:?}");
    assert!(alerts[0].starts_with("토큰 재발급 collect-01(06:00 회차): 멈춘 키라 건너뜁니다"), "{alerts:?}");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_finalize_still_running_at_the_morning_round_does_not_delay_it() {
    let config = Config { start: kst(day(18), 21, 0, 0), hold_finalize: Duration::from_secs(12 * 60 * 60), seed_history: false, ..Config::default() };
    let harness = Harness::start_with(config, |_| {});
    harness.until(kst(day(19), 6, 2, 0)).await;
    assert_eq!(harness.finalize_runs(), (1, 0), "전날 정리가 아직 돌고 있다");
    let revokes = harness.recorder.times_of("au10002");
    assert_eq!(revokes.len(), 3, "{revokes:?}");
    assert!(revokes.iter().all(|at| *at >= kst(day(19), 6, 0, 0)), "{revokes:?}");
    harness.finish().await;
}

#[tokio::test(start_paused = true)]
async fn a_shutdown_between_a_revoke_and_its_issue_still_issues_the_token() {
    let mut harness = start_day_off(saturday(5, 59, 0), Vec::new(), |_| SeedKey::born(friday_evening()));
    *harness.kiwoom.token_latency.lock().unwrap() = TOKEN_LATENCY;
    harness.until(saturday(6, 0, 1)).await;
    assert_eq!((harness.recorder.count("au10002"), harness.recorder.count("au10001")), (1, 0));
    harness.stop().await;
    assert_eq!((harness.recorder.count("au10002"), harness.recorder.count("au10001")), (1, 1));
    assert!(file_token(&harness, "collect-01").is_some_and(|token| token != seed_value("collect-01")));
}

async fn pool_gaps_after_a_failed_round(failed_round: KstTime, last_round: KstTime, watch_from: KstTime, watch_until: KstTime) -> Vec<String> {
    let outage = Outage { api: "au10002", from: failed_round, until: failed_round.plus_secs(60) };
    let harness = start_day_off(failed_round.plus_secs(-60), vec![outage], |name| {
        let index = KEYS.iter().position(|key| *key == name).unwrap() as i64;
        SeedKey::born(last_round.plus_secs(2 + 30 * index))
    });
    let pool = query_pool(&harness);
    harness.until(watch_from).await;
    let gaps = sample_query_pool(&harness, &pool, watch_until).await;
    harness.finish().await;
    gaps.iter().map(|gap| format!("{}~{} {}", gap.from, gap.until, gap.error)).collect()
}

#[tokio::test(start_paused = true)]
async fn a_failed_evening_round_leaves_no_query_gap_the_next_morning() {
    let gaps = pool_gaps_after_a_failed_round(saturday(20, 5, 0), saturday(6, 0, 0), kst(day(22), 5, 40, 0), kst(day(22), 6, 15, 0)).await;
    assert!(gaps.is_empty(), "조회 공백 {gaps:#?}");
}

#[tokio::test(start_paused = true)]
async fn a_failed_morning_round_leaves_no_query_gap_the_same_evening() {
    let gaps = pool_gaps_after_a_failed_round(saturday(6, 0, 0), friday_evening(), saturday(19, 40, 0), saturday(20, 20, 0)).await;
    assert!(gaps.is_empty(), "조회 공백 {gaps:#?}");
}

#[tokio::test(start_paused = true)]
async fn an_outage_while_tokens_near_their_expiry_empties_one_key_and_spares_the_usable_ones() {
    let outage = Outage { api: "au10001", from: saturday(12, 0, 0), until: saturday(12, 30, 0) };
    let harness = start_day_off(saturday(12, 0, 0), vec![outage], |_| SeedKey::born(kst(day(20), 12, 12, 0)));
    harness.until(saturday(12, 1, 50)).await;
    assert_eq!(revoked_names(&harness), ["collect-01"]);
    harness.until(saturday(12, 45, 0)).await;
    for name in KEYS {
        assert!(file_token(&harness, name).is_some_and(|token| token != seed_value(name)), "{name}");
    }
    harness.finish().await;
}
