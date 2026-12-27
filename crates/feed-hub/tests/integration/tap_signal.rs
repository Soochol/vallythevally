use contract::ingest::DemandKey;
use feed_ingest::{KeyName, TapProgress};
use tokio::sync::watch;
use tokio::time::{Duration, timeout};

async fn until(progress: &watch::Receiver<TapProgress>, what: &str, reached: impl FnMut(&TapProgress) -> bool) {
    let mut seen = progress.clone();
    if timeout(Duration::from_secs(30), seen.wait_for(reached)).await.is_err() {
        panic!("탭이 {what}에 이르지 않았다: {:?}", progress.borrow());
    }
}

pub async fn serving(progress: &watch::Receiver<TapProgress>, key: &str) {
    let name = KeyName(key.to_owned());
    until(progress, "소켓 읽기 시작", |progress| progress.keys.get(&name).is_some_and(|key| key.applied_demand().is_some())).await;
}

pub async fn link_up(progress: &watch::Receiver<TapProgress>, key: &str) {
    let name = KeyName(key.to_owned());
    until(progress, "연결 상태 처리", |progress| progress.keys.get(&name).is_some_and(|key| key.live() == Some(true))).await;
}

pub async fn demand_applied(progress: &watch::Receiver<TapProgress>, key: &str, wanted: &[DemandKey]) {
    let name = KeyName(key.to_owned());
    until(progress, "구독 적용", |progress| progress.keys.get(&name).and_then(|key| key.applied_demand()).is_some_and(|applied| wanted.iter().all(|key| applied.contains(key)))).await;
}
