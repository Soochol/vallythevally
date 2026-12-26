use std::collections::BTreeMap;
use std::sync::Arc;

use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::protocol::KeyName;

pub(super) type KeySeat = OwnedMutexGuard<()>;

#[derive(Clone)]
pub(super) struct KeyDesk(Arc<BTreeMap<KeyName, Arc<Mutex<()>>>>);

impl KeyDesk {
    pub(super) fn new(names: impl IntoIterator<Item = KeyName>) -> KeyDesk {
        KeyDesk(Arc::new(names.into_iter().map(|name| (name, Arc::default())).collect()))
    }

    fn seat(&self, name: &KeyName) -> Arc<Mutex<()>> {
        self.0.get(name).expect("키 자리는 데몬이 뜰 때 모든 키에 만든다").clone()
    }

    pub(super) async fn reserve(&self, name: &KeyName) -> KeySeat {
        self.seat(name).lock_owned().await
    }

    pub(super) fn try_reserve(&self, name: &KeyName) -> Option<KeySeat> {
        self.seat(name).try_lock_owned().ok()
    }

    pub(super) async fn reserve_all(&self) -> Vec<KeySeat> {
        let mut seats = Vec::with_capacity(self.0.len());
        for seat in self.0.values() {
            seats.push(seat.clone().lock_owned().await);
        }
        seats
    }
}
