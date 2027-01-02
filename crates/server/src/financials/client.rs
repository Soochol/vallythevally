use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::config::Secret;
use super::control::JobContext;
use super::model::{Basis, Company, Failure, Halt, Interrupt, Security};
use super::store::MarketDisclosure;

mod preferred;
mod discovery;

#[cfg(test)]
mod tls_tests;

pub type Row = BTreeMap<String, String>;
pub type TransmissionLog = Arc<std::sync::Mutex<Vec<tokio::time::Instant>>>;

const ATTEMPTS: u64 = 3;
const REQUEST_SPACING: Duration = Duration::from_millis(250);
pub const MARKET_DISCLOSURE_TYPES: [&str; 4] = ["B", "I", "C", "E"];
const FAIR_DISCLOSURE: &str = "I002";
const MAX_MARKET_DISCLOSURE_PAGES: u64 = 1000;
const MAX_UNZIPPED_BYTES: u64 = 128 * 1024 * 1024;

pub struct Client {
    http: reqwest::Client,
    kind_http: reqwest::Client,
    base: String,
    kind_base: String,
    key: Secret<String>,
    directory: Mutex<Option<Arc<Vec<Row>>>>,
    pace: Mutex<Option<tokio::time::Instant>>,
    spacing: Duration,
    transmissions: Option<TransmissionLog>,
    job: std::sync::Mutex<Option<JobContext>>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) enum Request { Json { endpoint: String, params: Vec<(String, String)> }, Archive { endpoint: String, params: Vec<(String, String)> } }

impl Client {
    pub fn new(key: Secret<String>, base: String, kind_base: String) -> Result<Self, Failure> {
        Self::with_spacing(key, base, kind_base, REQUEST_SPACING)
    }

    pub fn with_spacing(key: Secret<String>, base: String, kind_base: String, spacing: Duration) -> Result<Self, Failure> {
        let http = dart_http_builder().build().map_err(|_| Failure::Network)?;
        let kind_http = kind_http_builder().build().map_err(|_| Failure::Network)?;
        Ok(Self { http, kind_http, base, kind_base, key, directory: Mutex::new(None), pace: Mutex::new(None), spacing, transmissions: None, job: std::sync::Mutex::new(None) })
    }

    pub fn logging_transmissions(mut self, log: TransmissionLog) -> Self {
        self.transmissions = Some(log);
        self
    }

    pub(super) async fn begin_job(&self, job: JobContext) -> Result<(), Failure> {
        job.store().begin_requests(job.journal()).await?;
        *self.directory.lock().await = None;
        *self.job.lock().unwrap() = Some(job);
        Ok(())
    }

    fn job(&self) -> Option<JobContext> { self.job.lock().unwrap().clone() }

    fn check_halt(&self) -> Result<(), Halt> { self.job.lock().unwrap().as_ref().map_or(Ok(()), JobContext::check) }

    async fn cached<T: DeserializeOwned>(&self, request: &str) -> Result<Option<T>, Interrupt> {
        self.check_halt()?;
        let Some(job) = self.job() else { return Ok(None); };
        Ok(job.store().response(job.journal(), request).await?.map(|body| serde_json::from_str(&body).map_err(|_| Failure::Storage)).transpose()?)
    }

    async fn checkpoint<T: Serialize>(&self, request: &str, value: &T) -> Result<(), Failure> {
        if let Some(job) = self.job() {
            let body = serde_json::to_string(value).map_err(|_| Failure::Storage)?;
            job.store().save_response(job.journal(), request, body).await?;
        }
        Ok(())
    }

    async fn retry<T, F, Fut>(&self, send: F) -> Result<T, Interrupt>
    where F: FnMut() -> Fut, Fut: std::future::Future<Output = Result<T, Interrupt>> {
        self.retry_checked(|| self.check_halt(), send).await
    }

    async fn retry_checked<T, H, F, Fut>(&self, check: H, mut send: F) -> Result<T, Interrupt>
    where H: Fn() -> Result<(), Halt>, F: FnMut() -> Fut, Fut: std::future::Future<Output = Result<T, Interrupt>> {
        for attempt in 0..ATTEMPTS {
            check()?;
            let result = send().await;
            if !matches!(result, Err(Interrupt::Failure(Failure::Network | Failure::Remote))) || attempt + 1 == ATTEMPTS { return result; }
            tokio::time::sleep(self.spacing * (attempt + 1) as u32).await;
        }
        unreachable!()
    }

    async fn settle<T>(&self, result: Result<T, Interrupt>, request: Request) -> Result<T, Interrupt> {
        if let Err(Interrupt::Failure(failure)) = &result && let Some(job) = self.job() { job.stop_on(*failure, request).await?; }
        result
    }

    pub(super) async fn replay(&self, request: &Request) -> Result<(), Interrupt> {
        match request {
            Request::Json { endpoint, params } => {
                let params: Vec<_> = params.iter().map(|(key, value)| (key.as_str(), value.clone())).collect();
                let value = self.json(&self.bytes(endpoint, &params).await?)?;
                self.checkpoint(&format!("json/{endpoint}/{}", serde_json::to_string(&params).unwrap()), &value).await?;
            }
            Request::Archive { endpoint, params } => {
                let params: Vec<_> = params.iter().map(|(key, value)| (key.as_str(), value.clone())).collect();
                let files = self.archive_response(endpoint, &params).await?;
                self.checkpoint(&format!("archive/{endpoint}/{}", serde_json::to_string(&params).unwrap()), &files).await?;
            }
        }
        Ok(())
    }

    async fn bytes(&self, endpoint: &str, params: &[(&str, String)]) -> Result<Vec<u8>, Interrupt> {
        self.send_dart_request(endpoint, params, || self.check_halt()).await
    }

    async fn send_dart_request(
        &self,
        endpoint: &str,
        params: &[(&str, String)],
        halt: impl Fn() -> Result<(), Halt>,
    ) -> Result<Vec<u8>, Interrupt> {
        let mut pace = self.pace.lock().await;
        if let Some(last) = *pace { tokio::time::sleep_until(last + self.spacing).await; }
        halt()?;
        let sent_at = tokio::time::Instant::now();
        *pace = Some(sent_at);
        if let Some(log) = &self.transmissions { log.lock().unwrap().push(sent_at); }
        let response = self.http.get(format!("{}/api/{endpoint}", self.base)).query(&[("crtfc_key", self.key.expose())]).query(params).send().await.map_err(|_| Failure::Network)?;
        drop(pace);
        match response.status().as_u16() {
            401 | 403 => return Err(Failure::Authentication.into()),
            429 => return Err(Failure::RateLimited.into()),
            _ if !response.status().is_success() => return Err(Failure::Remote.into()),
            _ => {}
        }
        let bytes = response.bytes().await.map_err(|_| Failure::Network)?;
        if bytes.len() > 64 * 1024 * 1024 { return Err(Failure::InvalidResponse.into()); }
        Ok(bytes.to_vec())
    }

    async fn direct_json(
        &self,
        endpoint: &str,
        params: &[(&str, String)],
        is_halted: &impl Fn() -> bool,
    ) -> Result<Value, Interrupt> {
        let check = || if is_halted() { Err(Halt::Paused) } else { Ok(()) };
        self.retry_checked(check, || async { Ok(self.json(&self.send_dart_request(endpoint, params, check).await?)?) }).await
    }

    fn json(&self, bytes: &[u8]) -> Result<Value, Failure> {
        let mut value: Value = serde_json::from_slice(bytes).map_err(|_| Failure::InvalidResponse)?;
        redact(&mut value, self.key.expose());
        check_status(value.get("status").and_then(Value::as_str).ok_or(Failure::InvalidResponse)?)?;
        Ok(value)
    }

    pub(crate) fn redact(&self, value: &str) -> String { value.replace(self.key.expose(), "[redacted]") }

    pub async fn response(&self, endpoint: &str, params: &[(&str, String)]) -> Result<Value, Interrupt> {
        let request = format!("json/{endpoint}/{}", serde_json::to_string(params).map_err(|_| Failure::InvalidResponse)?);
        if let Some(value) = self.cached(&request).await? { return Ok(value); }
        let result = self.retry(|| async { Ok(self.json(&self.bytes(endpoint, params).await?)?) }).await;
        let value = self.settle(result, Request::Json { endpoint: endpoint.into(), params: params.iter().map(|(key, value)| ((*key).into(), value.clone())).collect() }).await?;
        self.checkpoint(&request, &value).await?;
        Ok(value)
    }

    pub async fn rows(&self, endpoint: &str, params: &[(&str, String)]) -> Result<Vec<Row>, Interrupt> {
        let value = self.response(endpoint, params).await?;
        Ok(rows(&value)?)
    }

    pub async fn archive(&self, endpoint: &str, params: &[(&str, String)]) -> Result<Vec<(String, String)>, Interrupt> {
        let request = format!("archive/{endpoint}/{}", serde_json::to_string(params).map_err(|_| Failure::InvalidResponse)?);
        if let Some(value) = self.cached(&request).await? { return Ok(value); }
        let result = self.retry(|| self.archive_response(endpoint, params)).await;
        let files = self.settle(result, Request::Archive { endpoint: endpoint.into(), params: params.iter().map(|(key, value)| ((*key).into(), value.clone())).collect() }).await?;
        self.checkpoint(&request, &files).await?;
        Ok(files)
    }

    async fn archive_response(&self, endpoint: &str, params: &[(&str, String)]) -> Result<Vec<(String, String)>, Interrupt> {
        let bytes = self.bytes(endpoint, params).await?;
        if !bytes.starts_with(b"PK") { return Err(self.not_an_archive(&bytes)); }
        let key = self.key.expose().clone();
        let files = tokio::task::spawn_blocking(move || unzip(&bytes, &key)).await.map_err(|_| Failure::InvalidResponse)??;
        Ok(files)
    }

    fn not_an_archive(&self, bytes: &[u8]) -> Interrupt {
        if bytes.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{') {
            return self.json(bytes).err().unwrap_or(Failure::SourceUnavailable).into();
        }
        if let Ok(text) = std::str::from_utf8(bytes)
            && let Ok(xml) = roxmltree::Document::parse(text)
            && let Some(status) = xml.descendants().find(|n| n.has_tag_name("status")).and_then(|n| n.text()) {
            return check_status(status).err().unwrap_or(Failure::SourceUnavailable).into();
        }
        Failure::InvalidResponse.into()
    }

    pub async fn document(&self, receipt_no: &str) -> Result<String, Interrupt> {
        self.document_unless(receipt_no, || self.check_halt()).await
    }

    pub(super) async fn document_checked(&self, receipt_no: &str, is_halted: impl Fn() -> bool) -> Result<String, Interrupt> {
        self.document_unless(receipt_no, || if is_halted() { Err(Halt::Paused) } else { Ok(()) }).await
    }

    async fn document_unless(&self, receipt_no: &str, check: impl Fn() -> Result<(), Halt>) -> Result<String, Interrupt> {
        let params = [("rcept_no", receipt_no.to_owned())];
        self.retry_checked(&check, || async {
            let bytes = self.send_dart_request("document.xml", &params, &check).await?;
            if !bytes.starts_with(b"PK") {
                let missing = std::str::from_utf8(&bytes).is_ok_and(|text| text.contains("<status>014</status>"));
                return Err(if missing { Failure::SourceUnavailable.into() } else { self.not_an_archive(&bytes) });
            }
            let key = self.key.expose().clone();
            Ok(tokio::task::spawn_blocking(move || unzip_markup(&bytes, &key)).await.map_err(|_| Failure::InvalidResponse)??)
        }).await
    }

    pub async fn resolve(&self, stock: &str, preferred: bool) -> Result<Option<Security>, Interrupt> {
        let mut cached_directory = self.directory.lock().await;
        if cached_directory.is_none() {
            let files = self.archive("corpCode.xml", &[]).await?;
            let mut companies = Vec::new();
            for (_, xml) in files {
                let doc = roxmltree::Document::parse(&xml).map_err(|_| Failure::InvalidResponse)?;
                for node in doc.descendants().filter(|n| n.has_tag_name("list")) {
                    let row: Row = node.children().filter(|n| n.is_element()).filter_map(|n| n.text().map(|t| (n.tag_name().name().into(), t.trim().into()))).collect();
                    if row.get("corp_code").is_some_and(|s| digits(s, 8)) { companies.push(row); }
                }
            }
            if companies.is_empty() { return Err(Failure::InvalidResponse.into()); }
            *cached_directory = Some(Arc::new(companies));
        }
        let directory = cached_directory.as_ref().unwrap().clone();
        drop(cached_directory);
        let direct: Vec<_> = directory.iter().filter(|r| field(r, "stock_code") == stock).collect();
        if direct.len() > 1 { return Ok(None); }
        let (corp, evidence) = if direct.len() == 1 {
            (field(direct[0], "corp_code").to_owned(), "OpenDART/corpCode.xml".to_owned())
        } else {
            let candidates = self.kind_companies(stock).await?;
            if candidates.is_empty() && preferred {
                if let Some(link) = preferred::for_stock(stock) {
                    let body = self.kind_bytes(link.path, &[]).await?;
                    let text = std::str::from_utf8(&body).map_err(|_| Failure::InvalidResponse)?;
                    if !link.verify_notice(text)? { return Ok(None); }
                    let candidates = self.kind_companies(link.common_code).await?;
                    if !link.verify_company(&candidates, &directory) { return Ok(None); }
                    (link.corp_code.to_owned(), link.evidence())
                } else {
                    let Some(mapping) = self.discover_preferred(stock, &directory).await? else { return Ok(None); };
                    mapping
                }
            } else {
                if candidates.len() != 1 { return Ok(None); }
                let row = &candidates[0];
                if field(row, "repisusrtcd2") != stock || field(row, "secugrpId") != "ST" || !digits(field(row, "fssunqno"), 8) { return Ok(None); }
                (field(row, "fssunqno").to_owned(), "KRX KIND/common/searchcorpname.do/repisusrtcd2+fssunqno".to_owned())
            }
        };
        if preferred && let Some(link) = preferred::for_stock(stock) && corp != link.corp_code { return Ok(None); }
        let company = self.response("company.json", &[("corp_code", corp.clone())]).await?;
        if company.get("corp_code").is_some_and(|value| value != &corp) { return Err(Failure::InvalidResponse.into()); }
        let name = company["corp_name"].as_str().ok_or(Failure::InvalidResponse)?.to_owned();
        let fiscal_month = company["acc_mt"].as_str().and_then(|s| s.parse().ok()).filter(|m| (1..=12).contains(m));
        Ok(Some(Security {
            stock_code: stock.into(), company: Company { corp_code: corp, name, fiscal_month },
            share_class: (!preferred).then(|| "보통주".into()),
            share_class_reason: preferred.then(|| "preferred_issue_class_unverified".into()), evidence,
        }))
    }

    async fn kind_bytes(&self, path: &str, params: &[(&str, &str)]) -> Result<Vec<u8>, Interrupt> {
        let request = format!("kind/{path}/{}", serde_json::to_string(params).map_err(|_| Failure::InvalidResponse)?);
        if let Some(value) = self.cached(&request).await? { return Ok(value); }
        self.check_halt()?;
        let bytes = self.retry(|| async {
            self.check_halt()?;
            let response = self.kind_http.get(format!("{}{path}", self.kind_base)).query(params).send().await.map_err(|_| Failure::Network)?;
            if !response.status().is_success() { return Err(Failure::Remote.into()); }
            Ok(response.bytes().await.map_err(|_| Failure::Network)?)
        }).await?;
        if bytes.len() > 1024 * 1024 { return Err(Failure::InvalidResponse.into()); }
        let mut redacted = Vec::with_capacity(bytes.len());
        let mut remaining = bytes.as_ref();
        let key = self.key.expose().as_bytes();
        while !remaining.is_empty() {
            if !key.is_empty() && remaining.starts_with(key) { redacted.extend_from_slice(b"[redacted]"); remaining = &remaining[key.len()..]; }
            else { redacted.push(remaining[0]); remaining = &remaining[1..]; }
        }
        self.checkpoint(&request, &redacted).await?;
        Ok(redacted)
    }

    async fn kind_companies(&self, stock: &str) -> Result<Vec<Row>, Interrupt> {
        let bytes = self.kind_bytes("/common/searchcorpname.do", &[("method", "searchCorpNameJson"), ("searchCodeType", "number"), ("searchCorpName", stock)]).await?;
        Ok(serde_json::from_slice(&bytes).map_err(|_| Failure::InvalidResponse)?)
    }

    pub async fn disclosures(&self, corp: &str, today: &str) -> Result<Vec<Row>, Interrupt> {
        let through_date = self.job().map_or_else(|| today.into(), |job| job.through_date().to_owned());
        let mut result = BTreeMap::new();
        let mut total = None;
        for page in 1..=10000 {
            let value = self.response("list.json", &[("corp_code", corp.into()), ("bgn_de", "20150101".into()), ("end_de", through_date.clone()), ("last_reprt_at", "N".into()), ("pblntf_ty", "A".into()), ("page_no", page.to_string()), ("page_count", "100".into())]).await?;
            if value["status"] == "013" {
                return if page == 1 { Ok(Vec::new()) } else { Err(Failure::InvalidResponse.into()) };
            }
            let number = |key: &str| value[key].as_u64().or_else(|| value[key].as_str()?.parse().ok()).ok_or(Failure::InvalidResponse);
            let pages = number("total_page")?;
            if number("page_no")? != page || pages == 0 || pages > 10000 || total.is_some_and(|t| t != pages) { return Err(Failure::InvalidResponse.into()); }
            total = Some(pages);
            let rows = rows(&value)?;
            if rows.is_empty() { return Err(Failure::InvalidResponse.into()); }
            for row in rows {
                let receipt = field(&row, "rcept_no");
                if field(&row, "corp_code") != corp || !digits(receipt, 14) || result.contains_key(receipt) { return Err(Failure::InvalidResponse.into()); }
                result.insert(receipt.to_owned(), row);
            }
            if page == pages { return Ok(result.into_values().collect()); }
        }
        Err(Failure::InvalidResponse.into())
    }

    pub async fn market_disclosures(
        &self,
        bgn_de: &str,
        end_de: &str,
        fetched_at: i64,
    ) -> Result<Vec<MarketDisclosure>, Failure> {
        match self.market_disclosures_checked(bgn_de, end_de, fetched_at, || false).await {
            Ok(rows) => Ok(rows),
            Err(Interrupt::Failure(failure)) => Err(failure),
            Err(Interrupt::Halt(_)) => unreachable!(),
        }
    }

    pub(super) async fn market_disclosures_checked(
        &self,
        bgn_de: &str,
        end_de: &str,
        fetched_at: i64,
        is_halted: impl Fn() -> bool,
    ) -> Result<Vec<MarketDisclosure>, Interrupt> {
        let mut merged = BTreeMap::new();
        for pblntf_ty in MARKET_DISCLOSURE_TYPES {
            for row in self.disclosures_by_type_checked(bgn_de, end_de, pblntf_ty, None, fetched_at, &is_halted).await? {
                merged.insert(row.rcept_no.clone(), row);
            }
        }
        Ok(merged.into_values().collect())
    }

    pub(super) async fn fair_disclosures_checked(
        &self,
        bgn_de: &str,
        end_de: &str,
        fetched_at: i64,
        is_halted: impl Fn() -> bool,
    ) -> Result<Vec<MarketDisclosure>, Interrupt> {
        self.disclosures_by_type_checked(bgn_de, end_de, "I", Some(FAIR_DISCLOSURE), fetched_at, &is_halted).await
    }

    async fn disclosures_by_type_checked(
        &self,
        bgn_de: &str,
        end_de: &str,
        pblntf_ty: &str,
        detail: Option<&str>,
        fetched_at: i64,
        is_halted: &impl Fn() -> bool,
    ) -> Result<Vec<MarketDisclosure>, Interrupt> {
        let mut result = BTreeMap::new();
        let mut page = 1u64;
        let mut pages = 1u64;
        while page <= pages {
            if page > MAX_MARKET_DISCLOSURE_PAGES {
                return Err(Failure::InvalidResponse.into());
            }
            let mut params = vec![
                ("bgn_de", bgn_de.to_owned()),
                ("end_de", end_de.to_owned()),
                ("pblntf_ty", pblntf_ty.to_owned()),
                ("page_no", page.to_string()),
                ("page_count", "100".to_owned()),
            ];
            params.extend(detail.map(|detail| ("pblntf_detail_ty", detail.to_owned())));
            let value = self.direct_json("list.json", &params, is_halted).await?;
            if value["status"] == "013" {
                return if page == 1 { Ok(Vec::new()) } else { Err(Failure::InvalidResponse.into()) };
            }
            let number = |key: &str| value[key].as_u64().or_else(|| value[key].as_str()?.parse().ok()).ok_or(Failure::InvalidResponse);
            let total_page = number("total_page")?;
            if number("page_no")? != page || total_page == 0 || total_page > MAX_MARKET_DISCLOSURE_PAGES {
                return Err(Failure::InvalidResponse.into());
            }
            pages = total_page;
            let list = value["list"].as_array().ok_or(Failure::InvalidResponse)?;
            if page == 1 && list.is_empty() {
                return Err(Failure::InvalidResponse.into());
            }
            for item in list {
                let Some(disclosure) = parse_market_disclosure(item, pblntf_ty, fetched_at)? else {
                    continue;
                };
                result.insert(disclosure.rcept_no.clone(), disclosure);
            }
            page += 1;
        }
        Ok(result.into_values().collect())
    }

    pub async fn statement(&self, corp: &str, year: i32, report: &str) -> Result<Option<(Basis, Vec<Row>)>, Interrupt> {
        for basis in [Basis::CFS, Basis::OFS] {
            if let Some(rows) = self.statement_basis(corp, year, report, basis).await? { return Ok(Some((basis, rows))); }
        }
        Ok(None)
    }

    pub(super) async fn statement_basis(&self, corp: &str, year: i32, report: &str, basis: Basis) -> Result<Option<Vec<Row>>, Interrupt> {
        let params = [("corp_code", corp.into()), ("bsns_year", year.to_string()), ("reprt_code", report.into()), ("fs_div", format!("{basis:?}"))];
        let value = self.response("fnlttSinglAcntAll.json", &params).await?;
        if value["status"] == "013" { return Ok(None); }
        let rows = rows(&value)?;
        if rows.is_empty() || rows.iter().any(|r| field(r, "corp_code") != corp || field(r, "bsns_year") != year.to_string() || field(r, "reprt_code") != report || !digits(field(r, "rcept_no"), 14)) { return Err(Failure::InvalidResponse.into()); }
        Ok(Some(rows))
    }
}

pub fn field<'a>(row: &'a Row, key: &str) -> &'a str { row.get(key).map_or("", String::as_str) }
pub fn digits(s: &str, len: usize) -> bool { s.len() == len && s.bytes().all(|b| b.is_ascii_digit()) }

fn check_status(status: &str) -> Result<(), Failure> {
    match status {
        "000" | "013" => Ok(()),
        "010" | "011" | "012" | "901" => Err(Failure::Authentication),
        "020" => Err(Failure::RateLimited),
        _ => Err(Failure::Remote),
    }
}

fn optional_text<'a>(map: &'a serde_json::Map<String, Value>, key: &str) -> Result<&'a str, Failure> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(""),
        Some(Value::String(text)) => Ok(text.trim()),
        _ => Err(Failure::InvalidResponse),
    }
}

fn parse_market_disclosure(value: &Value, pblntf_ty: &str, fetched_at: i64) -> Result<Option<MarketDisclosure>, Failure> {
    let map = value.as_object().ok_or(Failure::InvalidResponse)?;
    let rcept_no = optional_text(map, "rcept_no")?;
    let rcept_dt = optional_text(map, "rcept_dt")?;
    if !digits(rcept_no, 14) || !digits(rcept_dt, 8) {
        return Err(Failure::InvalidResponse);
    }
    let stock_code = optional_text(map, "stock_code")?;
    if stock_code.is_empty() {
        return Ok(None);
    }
    Ok(Some(MarketDisclosure {
        rcept_no: rcept_no.to_owned(),
        rcept_dt: rcept_dt.to_owned(),
        corp_code: optional_text(map, "corp_code")?.to_owned(),
        stock_code: stock_code.to_owned(),
        corp_name: optional_text(map, "corp_name")?.to_owned(),
        report_nm: optional_text(map, "report_nm")?.to_owned(),
        pblntf_ty: pblntf_ty.to_owned(),
        flr_nm: optional_text(map, "flr_nm")?.to_owned(),
        rm: optional_text(map, "rm")?.to_owned(),
        fetched_at,
    }))
}

fn rows(value: &Value) -> Result<Vec<Row>, Failure> {
    if value["status"] == "013" { return Ok(Vec::new()); }
    value["list"].as_array().ok_or(Failure::InvalidResponse)?.iter().map(|v| {
        v.as_object().ok_or(Failure::InvalidResponse)?.iter().map(|(k, v)| Ok((k.clone(), v.as_str().ok_or(Failure::InvalidResponse)?.to_owned()))).collect()
    }).collect()
}

fn unzip(bytes: &[u8], key: &str) -> Result<Vec<(String, String)>, Failure> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| Failure::InvalidResponse)?;
    let mut result = Vec::new();
    let mut total = 0;
    for index in 0..zip.len() {
        let mut file = zip.by_index(index).map_err(|_| Failure::InvalidResponse)?;
        let name = file.name().to_owned();
        if !name.ends_with(".xml") && !name.ends_with(".xbrl") { continue; }
        total += file.size();
        if total > MAX_UNZIPPED_BYTES { return Err(Failure::InvalidResponse); }
        let mut xml = String::new();
        file.read_to_string(&mut xml).map_err(|_| Failure::InvalidResponse)?;
        if roxmltree::Document::parse(&xml).is_err() { return Err(Failure::InvalidResponse); }
        result.push((name.replace(key, "[redacted]"), xml.replace(key, "[redacted]")));
    }
    if result.is_empty() { return Err(Failure::SourceUnavailable); }
    Ok(result)
}

fn unzip_markup(bytes: &[u8], key: &str) -> Result<String, Failure> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| Failure::InvalidResponse)?;
    let mut markup = String::new();
    let mut total = 0;
    for index in 0..zip.len() {
        let mut file = zip.by_index(index).map_err(|_| Failure::InvalidResponse)?;
        total += file.size();
        if total > MAX_UNZIPPED_BYTES { return Err(Failure::InvalidResponse); }
        let mut raw = Vec::new();
        file.read_to_end(&mut raw).map_err(|_| Failure::InvalidResponse)?;
        match std::str::from_utf8(&raw) {
            Ok(text) => markup.push_str(text),
            Err(_) => {
                let (text, _, had_errors) = encoding_rs::EUC_KR.decode(&raw);
                if had_errors { return Err(Failure::InvalidResponse); }
                markup.push_str(&text);
            }
        }
    }
    if markup.is_empty() { return Err(Failure::SourceUnavailable); }
    Ok(markup.replace(key, "[redacted]"))
}

fn redact(value: &mut Value, key: &str) {
    match value {
        Value::String(text) => *text = text.replace(key, "[redacted]"),
        Value::Array(values) => values.iter_mut().for_each(|value| redact(value, key)),
        Value::Object(fields) => {
            *fields = std::mem::take(fields).into_iter().map(|(name, mut value)| {
                redact(&mut value, key);
                (name.replace(key, "[redacted]"), value)
            }).collect();
        }
        _ => {}
    }
}

fn dart_http_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().tls_backend_native().user_agent(concat!("vallythevally/", env!("CARGO_PKG_VERSION"))).timeout(Duration::from_secs(30)).redirect(reqwest::redirect::Policy::none())
}

fn kind_http_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().tls_backend_rustls().timeout(Duration::from_secs(30)).redirect(reqwest::redirect::Policy::none())
}

#[cfg(test)]
mod markup_tests {
    use std::io::Write;

    use super::*;

    #[test]
    fn exchange_markup_that_is_not_xml_is_read_in_either_encoding() {
        let markup = "<html><meta charset=\"euc-kr\"><body>결산실적 공시예정일 synthetic-key</body></html>";
        for bytes in [markup.as_bytes().to_vec(), encoding_rs::EUC_KR.encode(markup).0.into_owned()] {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            zip.start_file("1.xml", zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(&bytes).unwrap();
            let bytes = zip.finish().unwrap().into_inner();
            assert_eq!(unzip_markup(&bytes, "synthetic-key").unwrap(), markup.replace("synthetic-key", "[redacted]"));
            assert_eq!(unzip(&bytes, "synthetic-key"), Err(Failure::InvalidResponse));
        }
    }
}
