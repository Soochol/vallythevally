use std::collections::HashMap;
use std::future::Future;
use std::hash::Hash;
use std::sync::{Arc, Mutex};

use domain::KstTime;

use crate::clock::Clock;
use crate::market_source::GenerationTicket;

const LIST_TTL_SECS: i64 = 60;

struct Entry<V> {
    fetched_at: KstTime,
    value: V,
}

struct Entries<K, V> {
    generation: Option<GenerationTicket>,
    entries: HashMap<K, Entry<V>>,
}

pub(crate) struct ListCache<K, V> {
    state: Mutex<Entries<K, V>>,
    flights: Mutex<HashMap<K, Arc<tokio::sync::Mutex<()>>>>,
}

impl<K, V> Default for ListCache<K, V> {
    fn default() -> Self {
        ListCache { state: Mutex::new(Entries { generation: None, entries: HashMap::new() }), flights: Mutex::new(HashMap::new()) }
    }
}

impl<K: Hash + Eq + Clone, V: Clone> ListCache<K, V> {
    pub(crate) async fn get_or_fetch<E, Fut: Future<Output = Result<V, E>>>(
        &self,
        key: K,
        clock: &Clock,
        ticket: impl Fn() -> GenerationTicket,
        fetch: impl FnOnce() -> Fut,
    ) -> Result<(KstTime, V), E> {
        let generation = ticket();
        if let Some(hit) = self.fresh(&key, clock.now(), generation) {
            return Ok(hit);
        }
        let flight = self.flights.lock().expect("목록 캐시 잠금").entry(key.clone()).or_default().clone();
        let _flight = flight.lock().await;
        if let Some(hit) = self.fresh(&key, clock.now(), generation) {
            return Ok(hit);
        }
        let value = fetch().await?;
        let fetched_at = clock.now();
        self.store(key, fetched_at, ticket(), generation, value.clone());
        Ok((fetched_at, value))
    }

    fn fresh(&self, key: &K, now: KstTime, generation: GenerationTicket) -> Option<(KstTime, V)> {
        let mut state = self.state.lock().expect("목록 캐시 잠금");
        state.roll(generation);
        state
            .entries
            .get(key)
            .filter(|entry| (0..LIST_TTL_SECS).contains(&(now.unix() - entry.fetched_at.unix())))
            .map(|entry| (entry.fetched_at, entry.value.clone()))
    }

    fn store(&self, key: K, fetched_at: KstTime, generation: GenerationTicket, started: GenerationTicket, value: V) {
        let mut state = self.state.lock().expect("목록 캐시 잠금");
        state.roll(generation);
        if started == generation {
            state.entries.insert(key, Entry { fetched_at, value });
        }
    }
}

impl<K, V> Entries<K, V> {
    fn roll(&mut self, generation: GenerationTicket) {
        if self.generation != Some(generation) {
            self.generation = Some(generation);
            self.entries.clear();
        }
    }
}
