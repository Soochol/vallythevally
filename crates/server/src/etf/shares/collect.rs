use super::*;

#[derive(Deserialize)]
pub(super) struct KrxResponse {
    #[serde(rename = "OutBlock_1", default)]
    out_block_1: Vec<KrxRow>,
}

#[derive(Deserialize)]
pub(super) struct KrxRow {
    #[serde(rename = "BAS_DD", default)]
    bas_dd: String,
    #[serde(rename = "ISU_CD", default)]
    isu_cd: String,
    #[serde(rename = "ISU_NM", default)]
    isu_nm: String,
    #[serde(rename = "TDD_CLSPRC", default)]
    tdd_clsprc: String,
    #[serde(rename = "NAV", default)]
    nav: String,
    #[serde(rename = "ACC_TRDVAL", default)]
    acc_trdval: String,
    #[serde(rename = "MKTCAP", default)]
    mktcap: String,
    #[serde(rename = "INVSTASST_NETASST_TOTAMT", default)]
    invstasst_netasst_totamt: String,
    #[serde(rename = "LIST_SHRS", default)]
    list_shrs: String,
}

pub enum FetchError {
    AuthFailed(String),
    RateLimited(String),
    Other(String),
}

pub trait SharesSource: Send + Sync {
    fn fetch_day(&self, day: KstDate) -> Pin<Box<dyn Future<Output = Result<Vec<StoredSharesRow>, FetchError>> + Send + '_>>;
}

pub struct KrxClient {
    http: reqwest::Client,
    base: String,
    api_key: Secret<String>,
}

impl KrxClient {
    pub fn new(base: String, api_key: Secret<String>) -> Result<KrxClient, reqwest::Error> {
        let http = reqwest::Client::builder()
            .tls_backend_native()
            .user_agent(concat!("vallythevally/", env!("CARGO_PKG_VERSION")))
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(KrxClient { http, base, api_key })
    }

    pub async fn fetch_day(&self, day: KstDate) -> Result<Vec<StoredSharesRow>, FetchError> {
        let yyyymmdd = day.yyyymmdd();
        let url = format!("{}/svc/apis/etp/etf_bydd_trd?basDd={yyyymmdd}", self.base);
        let response = self
            .http
            .get(&url)
            .header("AUTH_KEY", self.api_key.expose())
            .send()
            .await
            .map_err(|e| FetchError::Other(format!("KRX 요청 실패: {}", e.without_url())))?;
        let status = response.status().as_u16();
        if status == 401 || status == 403 {
            return Err(FetchError::AuthFailed(format!("KRX Open API 인증 실패 (HTTP {status})")));
        }
        if status == 429 {
            return Err(FetchError::RateLimited("KRX Open API 일일 호출 한도를 초과했습니다 (HTTP 429)".into()));
        }
        if !(200..300).contains(&status) {
            return Err(FetchError::Other(format!("KRX 응답 오류 (HTTP {status})")));
        }
        let body = response
            .bytes()
            .await
            .map_err(|e| FetchError::Other(format!("KRX 응답 수신 실패: {}", e.without_url())))?;
        if body.len() > MAX_BODY_BYTES {
            return Err(FetchError::Other(format!("KRX 응답이 {MAX_BODY_BYTES}바이트를 넘습니다")));
        }
        parse_krx_response(&body, day).map_err(FetchError::Other)
    }
}

impl SharesSource for KrxClient {
    fn fetch_day(&self, day: KstDate) -> Pin<Box<dyn Future<Output = Result<Vec<StoredSharesRow>, FetchError>> + Send + '_>> {
        Box::pin(KrxClient::fetch_day(self, day))
    }
}

pub trait SharesCollectHost: Send + Sync + 'static {
    fn shares(&self) -> &EtfSharesBook;
    fn clock(&self) -> &Clock;
}

impl SharesCollectHost for AppState {
    fn shares(&self) -> &EtfSharesBook {
        self.etf.shares()
    }

    fn clock(&self) -> &Clock {
        &self.clock
    }
}

pub struct StandaloneSharesHost {
    shares: EtfSharesBook,
    clock: Clock,
}

impl StandaloneSharesHost {
    pub fn new(clock: Clock) -> Self {
        Self { shares: EtfSharesBook::default(), clock }
    }
}

impl SharesCollectHost for StandaloneSharesHost {
    fn shares(&self) -> &EtfSharesBook {
        &self.shares
    }

    fn clock(&self) -> &Clock {
        &self.clock
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SharesSchedule {
    pub spacing: Duration,
    pub skip_market_hours: bool,
}

impl SharesSchedule {
    pub fn server_default() -> Self {
        Self { spacing: CALL_SPACING, skip_market_hours: false }
    }

    pub fn after_close() -> Self {
        Self { spacing: CALL_SPACING, skip_market_hours: true }
    }
}

pub(super) fn parse_krx_code(raw: &str) -> Option<StockCode> {
    let trimmed = raw.trim();
    if let Ok(code) = StockCode::parse(trimmed) {
        return Some(code);
    }
    if trimmed.len() == 12 && trimmed.starts_with("KR7") {
        return StockCode::parse(&trimmed[3..9]).ok();
    }
    None
}

pub(super) fn parse_u64_field(raw: &str) -> u64 {
    let cleaned: String = raw.trim().chars().filter(|&c| c != ',').collect();
    cleaned.parse::<u64>().unwrap_or(0)
}

pub(super) fn parse_f64_field(raw: &str) -> f64 {
    let cleaned: String = raw.trim().chars().filter(|&c| c != ',').collect();
    cleaned.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(0.0)
}

pub(super) fn parse_krx_response(body: &[u8], expected_day: KstDate) -> Result<Vec<StoredSharesRow>, String> {
    let parsed: KrxResponse = serde_json::from_slice(body).map_err(|e| format!("KRX JSON을 읽을 수 없습니다: {e}"))?;
    if parsed.out_block_1.is_empty() {
        return Ok(Vec::new());
    }
    let expected = expected_day.yyyymmdd();
    let mut rows = Vec::with_capacity(parsed.out_block_1.len());
    let mut seen = BTreeSet::new();
    for item in parsed.out_block_1 {
        let bas_dd = item.bas_dd.trim();
        if !bas_dd.is_empty() && bas_dd != expected {
            return Err(format!("기준일({bas_dd})이 요청일({expected})과 다릅니다"));
        }
        let Some(code) = parse_krx_code(&item.isu_cd) else { continue };
        let listed_shares = parse_u64_field(&item.list_shrs);
        if listed_shares == 0 {
            continue;
        }
        if !seen.insert(code) {
            return Err(format!("중복 ETF 코드가 있습니다: {}", code.as_str()));
        }
        rows.push(StoredSharesRow {
            code: code.as_str().into(),
            name: item.isu_nm.trim().into(),
            listed_shares,
            aum_won: parse_u64_field(&item.invstasst_netasst_totamt),
            market_cap_won: parse_u64_field(&item.mktcap),
            nav: parse_f64_field(&item.nav),
            close_price: parse_u64_field(&item.tdd_clsprc),
            trading_value_won: parse_u64_field(&item.acc_trdval),
        });
    }
    Ok(rows)
}

pub(super) fn day_file_path(dir: &Path, day: KstDate) -> PathBuf {
    dir.join(DAYS_DIR).join(format!("{}.json", day.yyyymmdd()))
}

pub(super) async fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    let temporary = path.with_file_name(format!(".{name}.tmp-{}", std::process::id()));
    let write_result = async {
        let mut file = tokio::fs::File::create(&temporary).await?;
        file.write_all(bytes).await?;
        file.sync_all().await?;
        Ok::<(), std::io::Error>(())
    }
    .await;
    if let Err(error) = write_result {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(error);
    }
    tokio::fs::rename(&temporary, path).await
}

pub(super) async fn save_day(dir: &Path, day: KstDate, rows: &[StoredSharesRow]) -> std::io::Result<()> {
    let days_dir = dir.join(DAYS_DIR);
    tokio::fs::create_dir_all(&days_dir).await?;
    let stored = StoredSharesDay { schema_version: STORED_SCHEMA_VERSION, date: day.to_string(), rows: rows.to_vec() };
    write_atomically(&day_file_path(dir, day), &serde_json::to_vec(&stored)?).await
}

pub(super) async fn save_state(dir: &Path, state: &StoredSharesState) -> std::io::Result<()> {
    tokio::fs::create_dir_all(dir).await?;
    write_atomically(&dir.join(STATE_FILE), &serde_json::to_vec(state)?).await
}

pub(super) async fn load_from_disk(dir: &Path) -> (BTreeMap<KstDate, HashMap<StockCode, DayRecord>>, StoredSharesState) {
    let state = match tokio::fs::read(dir.join(STATE_FILE)).await {
        Ok(bytes) => serde_json::from_slice::<StoredSharesState>(&bytes).unwrap_or_default().with_trusted_empty_days(),
        Err(_) => StoredSharesState::default(),
    };
    let mut days = BTreeMap::new();
    let Ok(mut entries) = tokio::fs::read_dir(dir.join(DAYS_DIR)).await else {
        return (days, state);
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let file_name = entry.file_name().to_string_lossy().into_owned();
        let Some(stem) = file_name.strip_suffix(".json") else { continue };
        let Some(day) = KstDate::parse_yyyymmdd(stem) else { continue };
        let Ok(bytes) = tokio::fs::read(entry.path()).await else { continue };
        match decode_day_file(&bytes, day) {
            Ok(map) if is_closed_day(&map) => {}
            Ok(map) => {
                days.insert(day, map);
            }
            Err(reason) => tracing::warn!(file = %entry.path().display(), %reason, "저장된 ETF 상장좌수 파일을 싣지 않습니다"),
        }
    }
    (days, state)
}

pub(super) fn decode_day_file(bytes: &[u8], expected_day: KstDate) -> Result<HashMap<StockCode, DayRecord>, String> {
    let stored: StoredSharesDay = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    if stored.schema_version != STORED_SCHEMA_VERSION || stored.date != expected_day.to_string() {
        return Err("자료 버전 또는 기준일이 파일 위치와 다릅니다".into());
    }
    Ok(to_record_map(&stored.rows))
}

pub(super) fn to_record_map(rows: &[StoredSharesRow]) -> HashMap<StockCode, DayRecord> {
    let mut map = HashMap::with_capacity(rows.len());
    for row in rows {
        let Ok(code) = StockCode::parse(&row.code) else { continue };
        map.insert(
            code,
            DayRecord {
                name: row.name.clone(),
                listed_shares: row.listed_shares,
                aum_won: row.aum_won,
                market_cap_won: row.market_cap_won,
                nav: row.nav,
                close_price: row.close_price,
                trading_value_won: row.trading_value_won,
            },
        );
    }
    map
}

pub(super) fn is_closed_day(rows: &HashMap<StockCode, DayRecord>) -> bool {
    let unpriced = rows.values().filter(|row| row.close_price == 0 && row.nav <= 0.0).count();
    unpriced * 2 > rows.len()
}

pub(super) fn is_weekday(day: KstDate) -> bool {
    !matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
}

pub(super) fn latest_candidate_day(now: KstTime) -> KstDate {
    let today = now.kst_date();
    if is_weekday(today) && now >= KstTime::from_kst_civil(today, FIRST_SAME_DAY_SLOT) {
        today
    } else {
        let mut cursor = today.add_days(-1);
        while !is_weekday(cursor) {
            cursor = cursor.add_days(-1);
        }
        cursor
    }
}

pub(super) fn next_schedule_slot(now: KstTime) -> KstTime {
    let today = now.kst_date();
    for slot in SCHEDULE_SLOTS {
        let at = KstTime::from_kst_civil(today, slot);
        if at > now {
            return at;
        }
    }
    KstTime::from_kst_civil(today.add_days(1), SCHEDULE_SLOTS[0])
}

pub(super) fn is_market_hours_wait(now: KstTime) -> bool {
    let today = now.kst_date();
    is_weekday(today)
        && now >= KstTime::from_kst_civil(today, MARKET_HOURS_START)
        && now < KstTime::from_kst_civil(today, FIRST_SAME_DAY_SLOT)
}

pub fn start(state: Arc<AppState>, dir: PathBuf, base_url: String, api_key: Option<Secret<String>>, backfill_days: u32) -> tokio::task::JoinHandle<()> {
    start_with_spacing(state, dir, base_url, api_key, backfill_days, CALL_SPACING)
}

pub(in crate::etf) fn start_with_spacing(state: Arc<AppState>, dir: PathBuf, base_url: String, api_key: Option<Secret<String>>, backfill_days: u32, spacing: Duration) -> tokio::task::JoinHandle<()> {
    let configured = api_key.is_some();
    state.etf.shares().configure(configured, backfill_days);
    tokio::spawn(async move {
        let (days, saved_state) = load_from_disk(&dir).await;
        state.etf.shares().restore(days, saved_state);
        let Some(key) = api_key else {
            tracing::info!("VALLY_KRX_API_KEY가 없어 ETF 상장좌수 받기를 끕니다");
            return;
        };
        match KrxClient::new(base_url, key) {
            Ok(client) => {
                let (_keep, stop) = watch::channel(false);
                let schedule = SharesSchedule { spacing, ..SharesSchedule::server_default() };
                run_loop_loaded(state, dir, client, backfill_days as usize, schedule, stop).await;
            }
            Err(e) => tracing::error!(error = %e, "KRX Open API용 HTTP 클라이언트를 만들 수 없습니다"),
        }
    })
}

pub(super) async fn wait_stop(stop: &mut watch::Receiver<bool>) {
    let _ = stop.wait_for(|stopped| *stopped).await;
}

pub async fn run_loop<H: SharesCollectHost, S: SharesSource>(host: Arc<H>, dir: PathBuf, source: S, backfill_days: u32, schedule: SharesSchedule, stop: watch::Receiver<bool>) {
    host.shares().configure(true, backfill_days);
    let (days, saved_state) = load_from_disk(&dir).await;
    host.shares().restore(days, saved_state);
    run_loop_loaded(host, dir, source, backfill_days as usize, schedule, stop).await;
}

pub(super) async fn run_loop_loaded<H: SharesCollectHost, S: SharesSource>(host: Arc<H>, dir: PathBuf, source: S, backfill_days: usize, schedule: SharesSchedule, mut stop: watch::Receiver<bool>) {
    loop {
        if *stop.borrow() {
            return;
        }
        let now = host.clock().now();
        if !(schedule.skip_market_hours && is_market_hours_wait(now)) {
            backfill_recent(host.as_ref(), &dir, &source, backfill_days, now, schedule.spacing, &mut stop).await;
            if *stop.borrow() {
                return;
            }
        }
        let wake_at = next_schedule_slot(host.clock().now());
        tokio::select! {
            biased;
            _ = wait_stop(&mut stop) => return,
            _ = host.clock().sleep_until(wake_at) => {}
        }
    }
}

pub(super) async fn backfill_recent<H: SharesCollectHost, S: SharesSource>(host: &H, dir: &Path, source: &S, target_days: usize, now: KstTime, spacing: Duration, stop: &mut watch::Receiver<bool>) {
    let start_day = latest_candidate_day(now);
    let today = now.kst_date();
    let mut cursor = start_day;
    let mut looked = 0i64;
    let mut covered = 0usize;
    let mut last_finished: Option<tokio::time::Instant> = None;

    host.shares().begin_backfill();

    while covered < target_days && looked < MAX_EMPTY_LOOKBACK_DAYS {
        if *stop.borrow() {
            break;
        }
        if !is_weekday(cursor) {
            cursor = cursor.add_days(-1);
            looked += 1;
            continue;
        }
        if host.shares().has_day(cursor) {
            covered += 1;
            cursor = cursor.add_days(-1);
            looked += 1;
            continue;
        }
        if host.shares().is_empty_day(cursor) {
            cursor = cursor.add_days(-1);
            looked += 1;
            continue;
        }
        if let Some(last) = last_finished {
            tokio::select! {
                biased;
                _ = wait_stop(stop) => break,
                _ = tokio::time::sleep_until(last + spacing) => {}
            }
        }
        let fetched = tokio::select! {
            biased;
            _ = wait_stop(stop) => break,
            result = source.fetch_day(cursor) => result,
        };
        let outcome = persist_day_outcome(host, dir, cursor, host.shares().is_settled(cursor, today), fetched).await;
        last_finished = Some(tokio::time::Instant::now());
        match outcome {
            StepOutcome::Stored => covered += 1,
            StepOutcome::Empty => {}
            StepOutcome::AbortLoop => break,
        }
        cursor = cursor.add_days(-1);
        looked += 1;
    }

    host.shares().finish_backfill();
}

#[derive(PartialEq, Eq)]
pub(super) enum StepOutcome {
    Stored,
    Empty,
    AbortLoop,
}

pub(super) async fn persist_day_outcome<H: SharesCollectHost>(host: &H, dir: &Path, day: KstDate, permanent_empty: bool, fetched: Result<Vec<StoredSharesRow>, FetchError>) -> StepOutcome {
    let at = UnixSeconds(host.clock().now().unix());
    match fetched {
        Ok(rows) if rows.is_empty() || is_closed_day(&to_record_map(&rows)) => {
            let state = host.shares().record_empty(day, permanent_empty, at);
            if let Err(e) = save_state(dir, &state).await {
                tracing::warn!(error = %e, "ETF 상장좌수 상태를 저장하지 못했습니다");
            }
            StepOutcome::Empty
        }
        Ok(rows) => {
            if let Err(e) = save_day(dir, day, &rows).await {
                tracing::warn!(date = %day, error = %e, "ETF 상장좌수 일별 파일을 저장하지 못했습니다");
                let state = host.shares().record_error(StoredErrorKind::Error, format!("저장 실패: {e}"), at);
                let _ = save_state(dir, &state).await;
                return StepOutcome::AbortLoop;
            }
            let state = host.shares().record_day(day, to_record_map(&rows), at);
            if let Err(e) = save_state(dir, &state).await {
                tracing::warn!(error = %e, "ETF 상장좌수 상태를 저장하지 못했습니다");
            }
            StepOutcome::Stored
        }
        Err(FetchError::AuthFailed(message)) => {
            tracing::warn!(date = %day, %message, "KRX Open API 인증 오류로 ETF 상장좌수 받기를 멈춥니다");
            let state = host.shares().record_error(StoredErrorKind::AuthFailed, message, at);
            let _ = save_state(dir, &state).await;
            StepOutcome::AbortLoop
        }
        Err(FetchError::RateLimited(message)) => {
            tracing::warn!(date = %day, %message, "KRX Open API 호출 한도로 ETF 상장좌수 받기를 멈춥니다");
            let state = host.shares().record_error(StoredErrorKind::RateLimited, message, at);
            let _ = save_state(dir, &state).await;
            StepOutcome::AbortLoop
        }
        Err(FetchError::Other(message)) => {
            tracing::warn!(date = %day, %message, "ETF 상장좌수 일별 자료 받기에 실패했습니다");
            let state = host.shares().record_error(StoredErrorKind::Error, message, at);
            let _ = save_state(dir, &state).await;
            StepOutcome::AbortLoop
        }
    }
}
