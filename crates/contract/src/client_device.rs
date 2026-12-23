use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum ClientOs {
    Windows,
    Macos,
    Linux,
    Android,
    Ios,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "contract/")]
pub enum ClientApp {
    Desktop,
    Chrome,
    Edge,
    Safari,
    Firefox,
    Samsung,
    Whale,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "contract/")]
pub struct ClientDevice {
    pub os: ClientOs,
    pub app: ClientApp,
}

impl ClientDevice {
    pub fn from_user_agent(text: &str) -> ClientDevice {
        fn first<T: Copy>(text: &str, marks: &[(&str, T)], other: T) -> T {
            marks.iter().find(|(mark, _)| text.contains(mark)).map_or(other, |(_, kind)| *kind)
        }
        let os = first(
            text,
            &[
                ("iPhone", ClientOs::Ios),
                ("iPad", ClientOs::Ios),
                ("Android", ClientOs::Android),
                ("Windows", ClientOs::Windows),
                ("Macintosh", ClientOs::Macos),
                ("Linux", ClientOs::Linux),
            ],
            ClientOs::Other,
        );
        let app = first(
            text,
            &[
                ("TikkDesktop/", ClientApp::Desktop),
                ("Whale/", ClientApp::Whale),
                ("SamsungBrowser/", ClientApp::Samsung),
                ("Edg/", ClientApp::Edge),
                ("EdgA/", ClientApp::Edge),
                ("EdgiOS/", ClientApp::Edge),
                ("Firefox/", ClientApp::Firefox),
                ("FxiOS/", ClientApp::Firefox),
                ("Chrome/", ClientApp::Chrome),
                ("CriOS/", ClientApp::Chrome),
                ("Safari/", ClientApp::Safari),
            ],
            ClientApp::Other,
        );
        ClientDevice { os, app }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_user_agent_is_reduced_to_the_os_and_app_kind() {
        for (text, os, app) in [
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36", ClientOs::Windows, ClientApp::Chrome),
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0", ClientOs::Windows, ClientApp::Edge),
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0 TikkDesktop/0.1.0", ClientOs::Windows, ClientApp::Desktop),
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Whale/4.30.0.0 Safari/537.36", ClientOs::Windows, ClientApp::Whale),
            ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", ClientOs::Macos, ClientApp::Safari),
            ("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", ClientOs::Linux, ClientApp::Firefox),
            ("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36", ClientOs::Android, ClientApp::Samsung),
            ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1", ClientOs::Ios, ClientApp::Chrome),
            ("curl/8.0", ClientOs::Other, ClientApp::Other),
        ] {
            assert_eq!(ClientDevice::from_user_agent(text), ClientDevice { os, app }, "{text}");
        }
    }
}
