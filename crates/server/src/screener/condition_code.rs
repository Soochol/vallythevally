use axum::Json;
use axum::body::Body;

use super::custom;
use super::rules::check_condition;
use super::to_code::{kind_name, period_of, recent_of, written};
use super::writing::Writing;
use crate::api::{BarField, Condition, ConditionCode, Direction, Extreme, IndicatorOutput, IndicatorOutputKind, MaOrder, ScreenPeriod};
use crate::http::ApiFailure;
use crate::user_routes::read_json;

const BODY_LIMIT: usize = 64 * 1024;

pub async fn condition_code_from(body: Body) -> Result<Json<ConditionCode>, ApiFailure> {
    let condition: Condition = read_json(body, BODY_LIMIT, "조건 본문").await?;
    condition_code(&condition).map(Json).map_err(ApiFailure::bad_request)
}

pub fn condition_code(condition: &Condition) -> Result<ConditionCode, String> {
    let name = output_name(condition)?;
    check_condition(condition)?;
    let mut writing = Writing::indicator();
    let expr = written(condition, &mut writing)?;
    let code = ConditionCode { source: writing.finish(name, &expr), output: IndicatorOutput { from: IndicatorOutputKind::Variable, name: name.to_owned() } };
    custom::check_code(period_of(condition).unwrap_or(ScreenPeriod::Day), recent_of(condition), &code)
        .map_err(|why| format!("{} 조건은 지표 코드로 옮길 수 없습니다. {why}", kind_name(condition)))?;
    Ok(code)
}

fn output_name(condition: &Condition) -> Result<&'static str, String> {
    let kind = kind_name(condition);
    Ok(match condition {
        Condition::NewHigh { field: BarField::Volume, .. } => "신고거래량",
        Condition::NewHigh { field: BarField::TradedValue, .. } => "신고거래대금",
        Condition::NewHigh { .. } => "신고가",
        Condition::NewLow { field: BarField::Volume, .. } => "신저거래량",
        Condition::NewLow { field: BarField::TradedValue, .. } => "신저거래대금",
        Condition::NewLow { .. } => "신저가",
        Condition::ValueRange { field: BarField::Volume, .. } => "기간_내_거래량",
        Condition::ValueRange { field: BarField::TradedValue, .. } => "기간_내_거래대금",
        Condition::ValueRange { .. } => "값_범위",
        Condition::Change { .. } => "등락률_조건",
        Condition::PriceCompare { .. } => "주가_비교",
        Condition::NearExtreme { extreme: Extreme::High, .. } => "고점_근접",
        Condition::NearExtreme { extreme: Extreme::Low, .. } => "저점_근접",
        Condition::Surge { .. } => "급증",
        Condition::VolumePercent { .. } => "거래량_비율",
        Condition::MaPosition { .. } => "이평_위치",
        Condition::MaAlignment { order: MaOrder::Bullish, .. } => "정배열",
        Condition::MaAlignment { order: MaOrder::Bearish, .. } => "역배열",
        Condition::MaCross { direction: Direction::Up, .. } => "상향_교차",
        Condition::MaCross { direction: Direction::Down, .. } => "하향_교차",
        Condition::Rsi { .. } => "RSI_조건",
        Condition::Macd { .. } => "MACD_조건",
        Condition::Stochastic { .. } => "스토캐스틱_조건",
        Condition::Bollinger { .. } => "볼린저_조건",
        Condition::Ichimoku { .. } => "일목_조건",
        Condition::ProgramNetBuy { .. } => "프로그램_순매수",
        Condition::WhaleNetBuy { .. } => "고래_순매수",
        Condition::ViTriggered { .. } => "VI_발동",
        Condition::Rank { .. } => return Err(format!("{kind} 조건은 전 종목을 견주는 순위라 지표 코드로 옮길 수 없습니다")),
        Condition::MarketCap { .. } => return Err(format!("{kind} 조건은 지표 코드가 시가총액으로 종목을 찾지 못해 옮길 수 없습니다")),
        Condition::VolumePivotBreakout { .. } => return Err(format!("{kind} 조건은 기준봉의 고가를 가리키는 값이 지표 언어에 없어 옮길 수 없습니다")),
        Condition::QuoteWall { .. } | Condition::QuoteTotals { .. } | Condition::QuoteRatio { .. } => return Err(format!("{kind} 조건은 분봉 호가 자료를 쓰는 조건이라 지표 코드로 옮길 수 없습니다")),
        Condition::CustomIndicator { .. } => return Err(format!("{kind} 조건은 이미 지표 코드입니다")),
    })
}

#[cfg(test)]
#[path = "condition_code_tests.rs"]
mod tests;
