use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::watch;

type Entry<T> = (i64, T);

struct Slot<T> {
    cached: Option<Entry<T>>,
    in_flight: Option<watch::Receiver<Option<Entry<T>>>>,
}

fn locked<T>(slot: &Mutex<Slot<T>>) -> MutexGuard<'_, Slot<T>> {
    slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct InFlightGuard<T> {
    slot: Arc<Mutex<Slot<T>>>,
    finished: bool,
}

impl<T> Drop for InFlightGuard<T> {
    fn drop(&mut self) {
        if !self.finished {
            locked(&self.slot).in_flight = None;
        }
    }
}

pub(super) struct SingleFlight<T> {
    slot: Arc<Mutex<Slot<T>>>,
}

impl<T: Clone + Send + Sync + 'static> SingleFlight<T> {
    pub(super) fn new() -> Self {
        Self { slot: Arc::new(Mutex::new(Slot { cached: None, in_flight: None })) }
    }

    pub(super) async fn get(&self, now_ms: i64, lifetime_ms: impl Fn(&T) -> i64, read: impl Future<Output = T> + Send + 'static) -> Option<Entry<T>> {
        let mut rx = {
            let mut slot = locked(&self.slot);
            if let Some((read_at_ms, value)) = slot.cached.as_ref()
                && (0..lifetime_ms(value)).contains(&(now_ms - *read_at_ms))
            {
                return Some((*read_at_ms, value.clone()));
            }
            if let Some(rx) = slot.in_flight.clone() {
                rx
            } else {
                let (tx, rx) = watch::channel(None);
                slot.in_flight = Some(rx.clone());
                let state = self.slot.clone();
                tokio::spawn(async move {
                    let mut guard = InFlightGuard { slot: state.clone(), finished: false };
                    let entry = (now_ms, read.await);
                    {
                        let mut slot = locked(&state);
                        slot.cached = Some(entry.clone());
                        slot.in_flight = None;
                        guard.finished = true;
                    }
                    let _ = tx.send(Some(entry));
                });
                rx
            }
        };
        rx.wait_for(Option::is_some).await.ok().and_then(|value| value.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::SingleFlight;

    #[tokio::test]
    async fn a_panicking_read_answers_nothing_and_the_next_caller_reads_again() {
        let cache = SingleFlight::<u32>::new();
        assert_eq!(cache.get(0, |_| 1_000, async { panic!("읽기가 터졌다") }).await, None);
        assert_eq!(cache.get(1, |_| 1_000, async { 7 }).await, Some((1, 7)));
        assert_eq!(cache.get(500, |_| 1_000, async { 8 }).await, Some((1, 7)));
        assert_eq!(cache.get(1_001, |_| 1_000, async { 9 }).await, Some((1_001, 9)));
    }
}
