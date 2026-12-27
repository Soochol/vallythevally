use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use collector::protocol::{Event, LaneLine};

const NO_EVENT_LIMIT: Duration = Duration::from_secs(30);

pub struct QueryEvents(Arc<Mutex<Receiver<Event>>>);

impl QueryEvents {
    pub fn new(events: Receiver<Event>) -> QueryEvents {
        QueryEvents(Arc::new(Mutex::new(events)))
    }

    pub async fn until_answering(&self) {
        self.until_lanes("조회 소켓이 열린다", |lanes| !lanes.is_empty()).await;
    }

    pub async fn until_lanes(&self, what: &'static str, reached: impl Fn(&[LaneLine]) -> bool + Send + 'static) {
        let events = self.0.clone();
        let waited = tokio::task::spawn_blocking(move || {
            let events = events.lock().unwrap();
            loop {
                match events.recv_timeout(NO_EVENT_LIMIT) {
                    Ok(Event::Lanes { lanes }) if reached(&lanes) => return Ok(()),
                    Ok(_) => {}
                    Err(error) => return Err(error),
                }
            }
        });
        waited.await.unwrap().unwrap_or_else(|error| panic!("{what}: 조회 자식의 소식이 끊겼다: {error}"));
    }
}
