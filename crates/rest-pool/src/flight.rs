use std::collections::HashMap;
use std::future::Future;
use std::hash::Hash;
use std::sync::{Arc, Mutex};

use tokio::sync::watch;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlightAborted;

type Running<K, V> = Arc<Mutex<HashMap<K, watch::Receiver<Option<V>>>>>;

pub struct SingleFlight<K, V> {
    running: Running<K, V>,
}

impl<K, V> Default for SingleFlight<K, V> {
    fn default() -> Self {
        SingleFlight { running: Arc::default() }
    }
}

struct Landing<K: Eq + Hash, V> {
    running: Running<K, V>,
    key: Option<K>,
}

impl<K: Eq + Hash, V> Drop for Landing<K, V> {
    fn drop(&mut self) {
        if let Some(key) = self.key.take() {
            self.running.lock().expect("합류 표 잠금").remove(&key);
        }
    }
}

impl<K, V> SingleFlight<K, V>
where
    K: Eq + Hash + Clone + Send + 'static,
    V: Clone + Send + Sync + 'static,
{
    pub fn new() -> Self {
        Self::default()
    }

    pub fn in_flight(&self) -> usize {
        self.running.lock().expect("합류 표 잠금").len()
    }

    pub async fn run<F, Fut>(&self, key: K, start: F) -> Result<V, FlightAborted>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = V> + Send + 'static,
    {
        let (mut landed, leading) = {
            let mut running = self.running.lock().expect("합류 표 잠금");
            match running.get(&key) {
                Some(joined) => (joined.clone(), None),
                None => {
                    let (result, landed) = watch::channel(None);
                    running.insert(key.clone(), landed.clone());
                    (landed, Some(result))
                }
            }
        };
        if let Some(result) = leading {
            let landing = Landing { running: self.running.clone(), key: Some(key) };
            let flight = start();
            tokio::spawn(async move {
                let value = flight.await;
                drop(landing);
                result.send_replace(Some(value));
            });
        }
        let value = landed.wait_for(Option::is_some).await.map_err(|_| FlightAborted)?;
        Ok(value.clone().expect("Some을 기다렸다"))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_hundred_callers_of_one_key_share_one_run_and_its_result() {
        let flights = Arc::new(SingleFlight::<&str, Arc<String>>::new());
        let runs = Arc::new(AtomicUsize::new(0));
        let callers: Vec<_> = (0..100)
            .map(|_| {
                let (flights, runs) = (flights.clone(), runs.clone());
                tokio::spawn(async move {
                    flights
                        .run("005930/1m", || async move {
                            runs.fetch_add(1, Ordering::SeqCst);
                            tokio::time::sleep(Duration::from_millis(40)).await;
                            Arc::new("봉".to_owned())
                        })
                        .await
                })
            })
            .collect();
        for caller in callers {
            assert_eq!(caller.await.unwrap().unwrap().as_str(), "봉");
        }
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert_eq!(flights.in_flight(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn the_run_finishes_for_the_others_when_the_first_caller_leaves() {
        let flights = Arc::new(SingleFlight::<u32, u32>::new());
        let first = {
            let flights = flights.clone();
            tokio::spawn(async move {
                flights
                    .run(1, || async {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        7
                    })
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(10)).await;
        first.abort();
        let second = flights.run(1, || async { 99 }).await;
        assert_eq!(second, Ok(7), "처음 부른 쪽이 떠나도 같은 조회의 결과를 받는다");
    }

    #[tokio::test(start_paused = true)]
    async fn a_later_call_after_the_run_lands_starts_a_new_run() {
        let flights = SingleFlight::<u32, u32>::new();
        assert_eq!(flights.run(1, || async { 1 }).await, Ok(1));
        assert_eq!(flights.run(1, || async { 2 }).await, Ok(2), "실패든 성공이든 끝난 결과는 붙잡아 두지 않는다");
        assert_eq!(flights.run(2, || async { 3 }).await, Ok(3));
    }

    #[tokio::test(start_paused = true)]
    async fn a_start_that_panics_before_its_future_exists_releases_the_key() {
        let flights = Arc::new(SingleFlight::<u32, u32>::new());
        let starter = flights.clone();
        let panicked = tokio::spawn(async move {
            starter
                .run(1, || -> std::future::Ready<u32> { panic!("합성 시작 실패") })
                .await
        })
        .await;
        assert!(panicked.is_err());
        assert_eq!(flights.in_flight(), 0);
        let next = tokio::time::timeout(Duration::from_secs(1), flights.run(1, || async { 5 })).await;
        assert_eq!(next, Ok(Ok(5)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_panicking_run_releases_its_key_and_reports_aborted() {
        let flights = SingleFlight::<u32, u32>::new();
        let aborted = flights.run(1, || async { panic!("합성 실패") }).await;
        assert_eq!(aborted, Err(FlightAborted));
        assert_eq!(flights.in_flight(), 0);
        assert_eq!(flights.run(1, || async { 5 }).await, Ok(5));
    }
}
