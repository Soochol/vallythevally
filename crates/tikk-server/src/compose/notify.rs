use std::io;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::net::{SocketAddr, UnixDatagram};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Target {
    Path(PathBuf),
    Abstract(Vec<u8>),
}

#[derive(Debug, Clone, Default)]
pub struct Notifier {
    target: Option<Target>,
}

impl Notifier {
    pub fn from_env() -> Notifier {
        Notifier::from_value(std::env::var("NOTIFY_SOCKET").ok().as_deref())
    }

    pub fn from_value(value: Option<&str>) -> Notifier {
        let target = match value.map(str::trim).filter(|value| !value.is_empty()) {
            Some(name) if name.starts_with('@') => Some(Target::Abstract(name.as_bytes()[1..].to_vec())),
            Some(path) if path.starts_with('/') => Some(Target::Path(PathBuf::from(path))),
            _ => None,
        };
        Notifier { target }
    }

    pub fn is_listening(&self) -> bool {
        self.target.is_some()
    }

    fn send(&self, message: &str) -> io::Result<()> {
        let Some(target) = &self.target else { return Ok(()) };
        let socket = UnixDatagram::unbound()?;
        match target {
            Target::Path(path) => socket.send_to(message.as_bytes(), path).map(drop),
            Target::Abstract(name) => socket.send_to_addr(message.as_bytes(), &SocketAddr::from_abstract_name(name)?).map(drop),
        }
    }

    fn send_logged(&self, message: &str) {
        if let Err(error) = self.send(message) {
            tracing::warn!(%error, message, "systemd에 알리지 못했다");
        }
    }

    pub fn ready(&self, status: &str) {
        self.send_logged(&format!("READY=1\nSTATUS={status}"));
    }

    pub fn status(&self, status: &str) {
        self.send_logged(&format!("STATUS={status}"));
    }

    pub fn stopping(&self) {
        self.send_logged("STOPPING=1");
    }
}
