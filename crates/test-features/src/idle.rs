use std::time::Duration;

const TURN: Duration = Duration::from_millis(1);
pub const SETTLING: Duration = Duration::from_millis(200);
const OUTSIDE_POLL: Duration = Duration::from_micros(200);

struct VirtualTime;

impl VirtualTime {
    fn enter() -> Self {
        tokio::time::pause();
        VirtualTime
    }
}

impl Drop for VirtualTime {
    fn drop(&mut self) {
        tokio::time::resume();
    }
}

pub async fn until_idle() {
    until_idle_while(|| false).await;
}

pub async fn until_idle_while(works_outside: impl Fn() -> bool) {
    until_idle_through(SETTLING, works_outside).await;
}

pub async fn until_idle_through(virtual_time: Duration, works_outside: impl Fn() -> bool) {
    let _virtual_time = VirtualTime::enter();
    let end = tokio::time::Instant::now() + virtual_time;
    while tokio::time::Instant::now() < end {
        while works_outside() {
            tokio::task::spawn_blocking(|| std::thread::sleep(OUTSIDE_POLL)).await.expect("바깥 일을 기다리는 스레드가 죽었습니다");
        }
        tokio::time::sleep(TURN).await;
    }
}
