use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;

use super::dto::{MarketOverviewPart, MarketOverviewThemesCard};
use super::session::{board_matches_day, observation_day, phase_at};
use super::shared::{Answer, shared_or_broker};
use super::{OverviewHost, host_trading_days, overview_source};
use crate::api::{ApiErrorCode, ApiErrorReason, Broker, UnixSeconds};
use crate::bars::BarError;
use crate::http::{ApiFailure, Lookup};
use crate::kiwoom::rest::Priority;
use crate::kiwoom_themes::{fetch_theme_list, walk_failure_at};
use crate::market_source::SourceFailure;
use crate::shared_data::{DataKind, broker_of_part, to_api_broker};

fn unsupported_by_source(feature: &str, now: domain::KstTime) -> crate::api::ApiErrorBody {
    let refusal = SourceFailure::new(ApiErrorCode::BadRequest, ApiErrorReason::UnsupportedBySource, format!("지금 쓰는 시세 공급원은 {feature}{} 받을 수 없습니다", josa::particle(feature, "을", "를")));
    Lookup::MarketOverview.failure(BarError::Source(refusal), now).into_body()
}

fn shared_themes(shared: &crate::shared_data::SharedData, now: domain::KstTime, is_trading_day: bool, obs_is_trading_day: bool) -> Result<MarketOverviewThemesCard, ApiFailure> {
    let expected_day = observation_day(now).yyyymmdd();
    let board = shared
        .is_ready(DataKind::IntradayThemes)
        .then(|| shared.intraday_themes.current())
        .flatten()
        .filter(|loaded| board_matches_day(&loaded.header.observation_date, &expected_day, !obs_is_trading_day));
    let Some(loaded) = board else {
        return Err(ApiFailure::new(ApiErrorCode::NotPrepared, "장중 테마 목록이 아직 준비되지 않았습니다"));
    };
    let source = broker_of_part(&loaded.header).map_or(Broker::Kiwoom, to_api_broker);
    Ok(MarketOverviewThemesCard {
        phase: phase_at(now, is_trading_day),
        received_at: Some(UnixSeconds(loaded.header.as_of)),
        source,
        themes: MarketOverviewPart::Ok { value: loaded.body.themes.clone() },
    })
}

pub async fn themes<H: OverviewHost>(State(host): State<Arc<H>>) -> Result<Json<MarketOverviewThemesCard>, ApiFailure> {
    let now = host.overview_clock().now();
    let (is_trading_day, obs_is_trading_day) = host_trading_days(host.as_ref(), now).await;
    let st = match shared_or_broker(host.as_ref(), shared_themes(host.overview_shared(), now, is_trading_day, obs_is_trading_day))? {
        Answer::Shared(card) => return Ok(Json(card)),
        Answer::AskBroker(st) => st,
    };
    let current_phase = phase_at(now, is_trading_day);
    if overview_source(st).broker == Broker::Kis {
        return Ok(Json(MarketOverviewThemesCard {
            phase: current_phase,
            received_at: None,
            source: Broker::Kis,
            themes: MarketOverviewPart::Failed { error: unsupported_by_source("장중 테마 목록", now) },
        }));
    }
    let rest = st.route.kiwoom_rest();
    match fetch_theme_list(&rest, 1, Priority::Screen, now).await {
        Ok(list) => Ok(Json(MarketOverviewThemesCard {
            phase: current_phase,
            received_at: Some(list.fetched_at),
            source: Broker::Kiwoom,
            themes: MarketOverviewPart::Ok { value: list.themes },
        })),
        Err(failure) => Ok(Json(MarketOverviewThemesCard {
            phase: current_phase,
            received_at: None,
            source: Broker::Kiwoom,
            themes: MarketOverviewPart::Failed { error: walk_failure_at(failure, now).into_body() },
        })),
    }
}
