use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use domain::KstTime;
use browser_contract::KiwoomEnvironment;
use market_time::Clock;
use broker_io::kiwoom::auth::{AuthError, KiwoomAuth, TokenGen};
use broker_io::kiwoom::rest::KiwoomRest;
use broker_io::kiwoom::token_watch::{FileToken, TokenChange, TokenFileWatch};
use broker_io::kiwoom::transport::Transport;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaneSpec {
    pub name: String,
    pub token_path: PathBuf,
    pub credential: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct LaneId(pub(crate) usize);

struct TokenSource {
    watch: TokenFileWatch,
    last_error: Option<String>,
}

pub(crate) struct Lane {
    pub(crate) name: String,
    pub(crate) rest: KiwoomRest,
    source: Mutex<TokenSource>,
}

impl Lane {
    pub(crate) fn new(spec: LaneSpec, transport: Arc<dyn Transport>, clock: Clock, total_per_second: Option<u32>) -> Lane {
        let rest = KiwoomRest::with_total_per_second(transport, KiwoomAuth::keyless(None), clock, KiwoomEnvironment::Real, total_per_second);
        let watch = TokenFileWatch::new(spec.token_path, spec.credential);
        Lane { name: spec.name, rest, source: Mutex::new(TokenSource { watch, last_error: None }) }
    }

    pub(crate) fn new_unpaced(spec: LaneSpec, transport: Arc<dyn Transport>, clock: Clock) -> Lane {
        let rest = KiwoomRest::with_send_spacing(transport, KiwoomAuth::keyless(None), clock, std::time::Duration::ZERO);
        let watch = TokenFileWatch::new(spec.token_path, spec.credential);
        Lane { name: spec.name, rest, source: Mutex::new(TokenSource { watch, last_error: None }) }
    }

    pub(crate) fn refresh(&self, now: KstTime) -> Option<bool> {
        let mut source = self.source.lock().expect("토큰 감시 잠금");
        let polled = source.watch.poll();
        let present = match polled {
            Ok(TokenChange::Unchanged) => return None,
            Ok(TokenChange::Replaced(Some(token))) if token.usable_at(now) => match self.adopt(&token, now) {
                Ok(_) => true,
                Err(error) => {
                    tracing::warn!(lane = %self.name, ?error, "토큰 파일의 토큰을 쓰지 못해 차선을 닫습니다");
                    false
                }
            },
            Ok(TokenChange::Replaced(_)) => false,
            Err(error) => {
                let text = error.to_string();
                if source.last_error.as_ref() != Some(&text) {
                    tracing::warn!(lane = %self.name, error = %text, "토큰 파일을 읽지 못해 차선을 닫습니다");
                }
                source.last_error = Some(text);
                self.forget_token(now);
                return Some(false);
            }
        };
        source.last_error = None;
        if !present {
            self.forget_token(now);
        }
        Some(present)
    }

    fn adopt(&self, token: &FileToken, now: KstTime) -> Result<TokenGen, AuthError> {
        self.rest.auth().release_key_rejection();
        token.adopt(self.rest.auth(), now)
    }

    fn forget_token(&self, now: KstTime) {
        let auth = self.rest.auth();
        if let Some((_, generation)) = auth.current(now) {
            let _ = auth.invalidate(generation);
        }
    }
}
