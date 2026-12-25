use crate::secrets::Secret;
use contract::session::LoginProvider;
use lettre::message::{Mailbox, MultiPart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Certificate, Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

pub const SMTP_TIMEOUT: Duration = Duration::from_secs(10);

pub struct LoginMail {
    pub to: String,
    pub code: String,
    pub link: String,
    pub connecting: Option<LoginProvider>,
}

fn brand(provider: LoginProvider) -> &'static str {
    match provider {
        LoginProvider::Google => "Google",
        LoginProvider::Naver => "네이버",
        LoginProvider::Email => "이메일",
    }
}

const NUMBER_HINT: &str = "단추가 열리지 않으면 이 숫자를 넣으세요.";
const CAUTION: &str = "10분 동안 한 번만 쓸 수 있습니다. 요청하지 않았다면 이 메일은 무시하세요. 숫자를 다른 사람에게 알려 주지 마세요.";

impl LoginMail {
    fn spaced_code(&self) -> String {
        let (head, tail) = self.code.split_at(self.code.len() / 2);
        format!("{head} {tail}")
    }

    pub fn subject(&self) -> String {
        format!("리트레이딩 로그인 {}", self.spaced_code())
    }

    fn lead(&self) -> String {
        match self.connecting {
            None => "아래 단추를 누르면 로그인됩니다.".to_owned(),
            Some(provider) => format!("{} 로그인을 이 이메일의 리트레이딩 계정에 연결하려는 요청입니다. 로그인하던 브라우저에서 아래 단추를 누르면 연결됩니다.", brand(provider)),
        }
    }

    pub fn text(&self) -> String {
        format!("리트레이딩\n\n{}\n{}\n\n{NUMBER_HINT}\n{}\n\n{CAUTION}\n", self.lead(), self.link, self.spaced_code())
    }

    pub fn html(&self) -> String {
        format!(
            "<!doctype html><html lang=\"ko\"><body style=\"margin:0;padding:24px;background:#f2f4f6;font-family:system-ui,sans-serif;color:#191f28\"><div style=\"max-width:420px;margin:0 auto;padding:32px;background:#ffffff;border-radius:16px;text-align:center\"><p style=\"margin:0 0 20px;font-size:20px;font-weight:700\">retrading</p><p style=\"margin:0 0 20px;font-size:15px;line-height:1.6\">{}</p><a href=\"{}\" style=\"display:inline-block;padding:14px 28px;border-radius:12px;background:#3182f6;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none\">리트레이딩 로그인</a><p style=\"margin:28px 0 8px;font-size:13px;color:#6b7684\">{NUMBER_HINT}</p><p style=\"margin:0 0 24px;font-size:32px;font-weight:700;letter-spacing:4px\">{}</p><p style=\"margin:0;font-size:12px;line-height:1.6;color:#8b95a1\">{CAUTION}</p></div></body></html>",
            self.lead(),
            self.link,
            self.spaced_code()
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Quota {
    Unused,
    MayBeUsed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MailFailure {
    pub quota: Quota,
    pub reason: &'static str,
}

impl MailFailure {
    pub const fn unused(reason: &'static str) -> MailFailure {
        MailFailure { quota: Quota::Unused, reason }
    }

    pub const fn may_be_used(reason: &'static str) -> MailFailure {
        MailFailure { quota: Quota::MayBeUsed, reason }
    }
}

const SMTP_TIMED_OUT: &str = "SMTP 응답이 시간 안에 오지 않았다";

fn smtp_failure(error: &lettre::transport::smtp::Error) -> MailFailure {
    if error.is_timeout() {
        MailFailure::may_be_used(SMTP_TIMED_OUT)
    } else if error.is_tls() {
        MailFailure::unused("SMTP TLS 연결에 실패했다")
    } else if error.is_permanent() {
        MailFailure::may_be_used("SMTP 서버가 메일을 거절했다")
    } else if error.is_transient() {
        MailFailure::unused("SMTP 서버가 잠시 받지 않는다")
    } else if error.is_client() {
        MailFailure::unused("SMTP 대화를 이어 가지 못했다")
    } else if error.to_string().starts_with("Connection error") {
        MailFailure::unused("SMTP 서버에 연결하지 못했다")
    } else {
        MailFailure::may_be_used("SMTP 전송에 실패했다")
    }
}

pub type MailFuture<'a> = Pin<Box<dyn Future<Output = Result<(), MailFailure>> + Send + 'a>>;

pub trait LoginMailer: Send + Sync {
    fn send(&self, mail: LoginMail) -> MailFuture<'_>;
}

#[derive(Clone)]
pub struct EmailDelivery {
    pub mailer: Arc<dyn LoginMailer>,
    pub daily_limit: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmtpSecurity {
    Starttls,
    Tls,
}

#[derive(Debug, Clone)]
pub struct SmtpSettings {
    pub host: String,
    pub port: u16,
    pub security: SmtpSecurity,
    pub username: String,
    pub password: Secret,
    pub from: Mailbox,
}

#[derive(Debug, Clone)]
pub struct MailSettings {
    pub smtp: SmtpSettings,
    pub daily_limit: u32,
}

pub struct SmtpMailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

impl SmtpMailer {
    pub fn new(settings: &SmtpSettings) -> Result<SmtpMailer, MailFailure> {
        SmtpMailer::build(settings, None)
    }

    pub fn trusting(settings: &SmtpSettings, root_certificate_pem: &[u8]) -> Result<SmtpMailer, MailFailure> {
        SmtpMailer::build(settings, Some(root_certificate_pem))
    }

    fn build(settings: &SmtpSettings, root_certificate_pem: Option<&[u8]>) -> Result<SmtpMailer, MailFailure> {
        let unusable = |_| MailFailure::unused("SMTP TLS 설정을 만들지 못했다");
        let mut parameters = TlsParameters::builder(settings.host.clone());
        if let Some(pem) = root_certificate_pem {
            parameters = parameters.add_root_certificate(Certificate::from_pem(pem).map_err(unusable)?);
        }
        let parameters = parameters.build_rustls().map_err(unusable)?;
        let tls = match settings.security {
            SmtpSecurity::Starttls => Tls::Required(parameters),
            SmtpSecurity::Tls => Tls::Wrapper(parameters),
        };
        let transport = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(settings.host.as_str())
            .port(settings.port)
            .tls(tls)
            .credentials(Credentials::new(settings.username.clone(), settings.password.expose().to_owned()))
            .timeout(Some(SMTP_TIMEOUT))
            .build();
        Ok(SmtpMailer { transport, from: settings.from.clone() })
    }

    fn message(&self, mail: &LoginMail) -> Result<Message, MailFailure> {
        let to = mail.to.parse::<Mailbox>().map_err(|_| MailFailure::unused("받는 주소를 읽지 못했다"))?;
        Message::builder()
            .from(self.from.clone())
            .to(to)
            .subject(mail.subject())
            .multipart(MultiPart::alternative_plain_html(mail.text(), mail.html()))
            .map_err(|_| MailFailure::unused("메일을 만들지 못했다"))
    }
}

impl LoginMailer for SmtpMailer {
    fn send(&self, mail: LoginMail) -> MailFuture<'_> {
        Box::pin(async move {
            let message = self.message(&mail)?;
            match tokio::time::timeout(SMTP_TIMEOUT, self.transport.send(message)).await {
                Err(_) => Err(MailFailure::may_be_used(SMTP_TIMED_OUT)),
                Ok(Err(error)) => Err(smtp_failure(&error)),
                Ok(Ok(_)) => Ok(()),
            }
        })
    }
}
