use std::io::ErrorKind;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use tokio::net::TcpStream;
use tokio::time::Instant;

use crate::store::ProbeMinute;

const ANSWER_LIMIT: Duration = Duration::from_secs(2);
const GATEWAY_PORT: u16 = 80;
const ROUTE_TABLE: &str = "/proc/self/net/route";
const DEFAULT_ROUTE: &str = "00000000";

pub(super) async fn round_trip_ms(target: SocketAddr) -> Option<u32> {
    let started = Instant::now();
    let answered = match tokio::time::timeout(ANSWER_LIMIT, TcpStream::connect(target)).await {
        Ok(Ok(_)) => true,
        Ok(Err(error)) => error.kind() == ErrorKind::ConnectionRefused,
        Err(_) => false,
    };
    answered.then(|| u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX))
}

pub(super) async fn gateway() -> Option<SocketAddr> {
    let table = tokio::fs::read_to_string(ROUTE_TABLE).await.ok()?;
    default_gateway(&table).map(|address| SocketAddr::from((address, GATEWAY_PORT)))
}

fn default_gateway(table: &str) -> Option<Ipv4Addr> {
    table.lines().skip(1).find_map(|line| {
        let mut columns = line.split_whitespace().skip(1);
        let (destination, gateway) = (columns.next()?, columns.next()?);
        let address = u32::from_str_radix(gateway, 16).ok().filter(|address| destination == DEFAULT_ROUTE && *address != 0)?;
        Some(Ipv4Addr::from(address.to_le_bytes()))
    })
}

pub(super) fn noted(minute: ProbeMinute, round_trip_ms: Option<u32>) -> ProbeMinute {
    ProbeMinute { slowest_ms: minute.slowest_ms.max(round_trip_ms), lost: Some(minute.lost.unwrap_or(0) + u32::from(round_trip_ms.is_none())) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gateway_is_the_default_route_of_the_kernel_table() {
        let table = "Iface\tDestination\tGateway \tFlags\nwlan0\t0000A8C0\t00000000\t0001\nwlan0\t00000000\t0100A8C0\t0003\n";
        assert_eq!(default_gateway(table), Some(Ipv4Addr::new(192, 168, 0, 1)));
        assert_eq!(default_gateway("Iface\tDestination\tGateway\n"), None);
    }

    #[test]
    fn a_minute_keeps_the_slowest_answer_and_counts_the_missing_ones() {
        let minute = [Some(3), None, Some(41), Some(5)].into_iter().fold(ProbeMinute::default(), noted);
        assert_eq!(minute, ProbeMinute { slowest_ms: Some(41), lost: Some(1) });
    }

    #[tokio::test]
    async fn a_refused_connection_is_still_an_answer() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        assert!(round_trip_ms(address).await.is_some());
        drop(listener);
        assert!(round_trip_ms(address).await.is_some());
    }
}
