use std::collections::{BTreeMap, BTreeSet};

use domain::{StockCode, Venue};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api_id::ApiId;
use crate::market::{MarketRequest, ParsedRows, collect_rows, collect_rows_observing, exchange_code, optional, signed_decimal, strip_kiwoom_stock_code, without_commas};
use crate::wire::{WireError, unsigned};

pub const THEME_PERIOD_DAYS: std::ops::RangeInclusive<u8> = 1..=99;

#[derive(Serialize)]
pub struct ThemeGroups {
    qry_tp: &'static str,
    stk_cd: &'static str,
    date_tp: String,
    thema_nm: &'static str,
    flu_pl_amt_tp: &'static str,
    stex_tp: &'static str,
}

impl ThemeGroups {
    pub fn by_change_rate(period_days: u8, venue: Venue) -> Option<Self> {
        THEME_PERIOD_DAYS.contains(&period_days).then(|| ThemeGroups { qry_tp: "0", stk_cd: "", date_tp: period_days.to_string(), thema_nm: "", flu_pl_amt_tp: "3", stex_tp: exchange_code(venue) })
    }
}

impl MarketRequest for ThemeGroups {
    const API_ID: ApiId = ApiId::Ka90001;
    type Response = ThemeGroupsResponse;
}

#[derive(Serialize)]
pub struct ThemeMembers {
    date_tp: String,
    thema_grp_cd: String,
    stex_tp: &'static str,
}

impl ThemeMembers {
    pub fn new(theme_code: &str, period_days: u8, venue: Venue) -> Option<Self> {
        let code = theme_code.trim();
        let plain = !code.is_empty() && code.len() <= 6 && code.bytes().all(|b| b.is_ascii_alphanumeric());
        (plain && THEME_PERIOD_DAYS.contains(&period_days)).then(|| ThemeMembers { date_tp: period_days.to_string(), thema_grp_cd: code.to_owned(), stex_tp: exchange_code(venue) })
    }
}

impl MarketRequest for ThemeMembers {
    const API_ID: ApiId = ApiId::Ka90002;
    type Response = ThemeMembersResponse;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitMove {
    Upper,
    Lower,
}

impl From<LimitMove> for browser_contract::KiwoomLimitMove {
    fn from(limit: LimitMove) -> Self {
        match limit {
            LimitMove::Upper => browser_contract::KiwoomLimitMove::Upper,
            LimitMove::Lower => browser_contract::KiwoomLimitMove::Lower,
        }
    }
}

fn limit_move(sign: &str) -> Option<LimitMove> {
    match sign.trim() {
        "1" => Some(LimitMove::Upper),
        "4" => Some(LimitMove::Lower),
        _ => None,
    }
}

fn unknown_keys<'a>(extras: impl IntoIterator<Item = &'a BTreeMap<String, Value>>) -> BTreeSet<String> {
    extras.into_iter().flat_map(|extra| extra.keys().cloned()).collect()
}

fn comma_unsigned(s: &str) -> Result<u64, WireError> {
    unsigned(&without_commas(s))
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ThemeGroupsResponse {
    thema_grp: Vec<ThemeGroupWireRow>,
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct ThemeGroupWireRow {
    thema_grp_cd: String,
    thema_nm: String,
    stk_num: String,
    flu_rt: String,
    rising_stk_num: String,
    fall_stk_num: String,
    dt_prft_rt: String,
    main_stk: String,
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ThemeGroupRow {
    pub code: String,
    pub name: String,
    pub stock_count: u64,
    pub change_rate: f64,
    pub period_return: f64,
    pub rising: u64,
    pub falling: u64,
    pub leaders: Vec<String>,
}

impl ThemeGroupsResponse {
    pub fn rows(&self) -> ParsedRows<ThemeGroupRow> {
        collect_rows(&self.thema_grp, parse_theme_group_row)
    }

    pub fn rows_observing(&self, on_error: impl FnMut(&WireError)) -> ParsedRows<ThemeGroupRow> {
        collect_rows_observing(&self.thema_grp, parse_theme_group_row, on_error)
    }

    pub fn unknown_fields(&self) -> BTreeSet<String> {
        unknown_keys(std::iter::once(&self.extra).chain(self.thema_grp.iter().map(|r| &r.extra)))
    }

    pub fn is_empty(&self) -> bool {
        self.thema_grp.is_empty()
    }
}

fn parse_theme_group_row(r: &ThemeGroupWireRow) -> Result<ThemeGroupRow, WireError> {
    let code = r.thema_grp_cd.trim();
    if code.is_empty() {
        return Err(WireError("테마그룹코드가 비었습니다".into()));
    }
    Ok(ThemeGroupRow {
        code: code.to_owned(),
        name: r.thema_nm.trim().to_owned(),
        stock_count: comma_unsigned(&r.stk_num)?,
        change_rate: signed_decimal(&r.flu_rt)?,
        period_return: signed_decimal(&r.dt_prft_rt)?,
        rising: comma_unsigned(&r.rising_stk_num)?,
        falling: comma_unsigned(&r.fall_stk_num)?,
        leaders: r.main_stk.split(',').map(str::trim).filter(|name| !name.is_empty()).map(str::to_owned).collect(),
    })
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ThemeMembersResponse {
    flu_rt: String,
    dt_prft_rt: String,
    thema_comp_stk: Vec<ThemeMemberWireRow>,
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct ThemeMemberWireRow {
    stk_cd: String,
    stk_nm: String,
    cur_prc: String,
    flu_sig: String,
    flu_rt: String,
    acc_trde_qty: String,
    dt_prft_rt_n: String,
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ThemeMemberRow {
    pub code: StockCode,
    pub name: String,
    pub price_won: u64,
    pub change_rate: f64,
    pub volume: u64,
    pub period_return: Option<f64>,
    pub limit: Option<LimitMove>,
}

impl ThemeMembersResponse {
    pub fn rows(&self) -> ParsedRows<ThemeMemberRow> {
        collect_rows(&self.thema_comp_stk, parse_theme_member_row)
    }

    pub fn rows_observing(&self, on_error: impl FnMut(&WireError)) -> ParsedRows<ThemeMemberRow> {
        collect_rows_observing(&self.thema_comp_stk, parse_theme_member_row, on_error)
    }

    pub fn theme_change_rate(&self) -> Option<f64> {
        optional(&self.flu_rt, signed_decimal).ok().flatten()
    }

    pub fn theme_period_return(&self) -> Option<f64> {
        optional(&self.dt_prft_rt, signed_decimal).ok().flatten()
    }

    pub fn unknown_fields(&self) -> BTreeSet<String> {
        unknown_keys(std::iter::once(&self.extra).chain(self.thema_comp_stk.iter().map(|r| &r.extra)))
    }

    pub fn is_empty(&self) -> bool {
        self.thema_comp_stk.is_empty()
    }
}

fn parse_theme_member_row(r: &ThemeMemberWireRow) -> Result<ThemeMemberRow, WireError> {
    Ok(ThemeMemberRow {
        code: strip_kiwoom_stock_code(&r.stk_cd)?,
        name: r.stk_nm.trim().to_owned(),
        price_won: comma_unsigned(&r.cur_prc)?,
        change_rate: signed_decimal(&r.flu_rt)?,
        volume: comma_unsigned(&r.acc_trde_qty)?,
        period_return: optional(&r.dt_prft_rt_n, signed_decimal)?,
        limit: limit_move(&r.flu_sig),
    })
}
