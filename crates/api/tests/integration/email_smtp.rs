use api::mail::{LoginMail, LoginMailer, Quota, SmtpMailer, SmtpSecurity};
use api::settings::Settings;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use contract::session::LoginProvider;
use openssl::asn1::Asn1Time;
use openssl::bn::{BigNum, MsbOption};
use openssl::hash::MessageDigest;
use openssl::pkey::{PKey, Private};
use openssl::rsa::Rsa;
use openssl::ssl::{SslAcceptor, SslMethod};
use openssl::x509::extension::{BasicConstraints, ExtendedKeyUsage, KeyUsage, SubjectAlternativeName};
use openssl::x509::{X509, X509Builder, X509NameBuilder};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

fn certificate(name: &str, key: &PKey<Private>, issuer: Option<(&X509, &PKey<Private>)>) -> X509 {
    let mut subject = X509NameBuilder::new().unwrap();
    subject.append_entry_by_text("CN", name).unwrap();
    let subject = subject.build();
    let mut serial = BigNum::new().unwrap();
    serial.rand(64, MsbOption::MAYBE_ZERO, false).unwrap();
    let mut builder = X509Builder::new().unwrap();
    builder.set_version(2).unwrap();
    builder.set_serial_number(&serial.to_asn1_integer().unwrap()).unwrap();
    builder.set_subject_name(&subject).unwrap();
    builder.set_issuer_name(issuer.map_or(&subject, |(certificate, _)| certificate.subject_name())).unwrap();
    builder.set_pubkey(key).unwrap();
    builder.set_not_before(&Asn1Time::days_from_now(0).unwrap()).unwrap();
    builder.set_not_after(&Asn1Time::days_from_now(2).unwrap()).unwrap();
    match issuer {
        None => {
            builder.append_extension(BasicConstraints::new().critical().ca().build().unwrap()).unwrap();
            builder.append_extension(KeyUsage::new().critical().key_cert_sign().build().unwrap()).unwrap();
        }
        Some((certificate, _)) => {
            builder.append_extension(BasicConstraints::new().build().unwrap()).unwrap();
            builder.append_extension(ExtendedKeyUsage::new().server_auth().build().unwrap()).unwrap();
            let names = SubjectAlternativeName::new().ip("127.0.0.1").build(&builder.x509v3_context(Some(certificate), None)).unwrap();
            builder.append_extension(names).unwrap();
        }
    }
    builder.sign(issuer.map_or(key, |(_, signer)| signer), MessageDigest::sha256()).unwrap();
    builder.build()
}

struct Authority {
    root_pem: Vec<u8>,
    acceptor: Arc<SslAcceptor>,
}

fn authority() -> Authority {
    let root_key = PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap();
    let root = certificate("tikk test root", &root_key, None);
    let leaf_key = PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap();
    let leaf = certificate("127.0.0.1", &leaf_key, Some((&root, &root_key)));
    let mut acceptor = SslAcceptor::mozilla_intermediate_v5(SslMethod::tls_server()).unwrap();
    acceptor.set_private_key(&leaf_key).unwrap();
    acceptor.set_certificate(&leaf).unwrap();
    Authority { root_pem: root.to_pem().unwrap(), acceptor: Arc::new(acceptor.build()) }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Behaviour {
    Starttls,
    Implicit,
    PlainOnly,
    Refusing(&'static str),
    HangingUp,
    Silent,
}

#[derive(Default)]
struct Heard {
    plain: Vec<String>,
    encrypted: Vec<String>,
    message: String,
}

fn read_line(stream: &mut impl Read) -> Option<String> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        if stream.read(&mut byte).ok()? == 0 {
            return None;
        }
        line.push(byte[0]);
        if byte[0] == b'\n' {
            return Some(String::from_utf8_lossy(&line).trim_end().to_owned());
        }
    }
}

fn say(stream: &mut impl Write, line: &str) -> Option<()> {
    stream.write_all(format!("{line}\r\n").as_bytes()).ok()?;
    stream.flush().ok()
}

fn converse<S: Read + Write>(stream: &mut S, heard: &Mutex<Heard>, encrypted: bool, behaviour: Behaviour) -> Option<bool> {
    loop {
        let line = read_line(stream)?;
        {
            let mut heard = heard.lock().unwrap();
            if encrypted { heard.encrypted.push(line.clone()) } else { heard.plain.push(line.clone()) }
        }
        let verb = line.split([' ', ':']).next().unwrap_or_default().to_ascii_uppercase();
        match verb.as_str() {
            "EHLO" => {
                say(stream, "250-fake")?;
                if behaviour != Behaviour::PlainOnly && !encrypted {
                    say(stream, "250-STARTTLS")?;
                }
                say(stream, "250 AUTH PLAIN")?;
            }
            "STARTTLS" => {
                say(stream, "220 go ahead")?;
                return Some(true);
            }
            "AUTH" => say(stream, "235 ok")?,
            "RCPT" if matches!(behaviour, Behaviour::Refusing(_)) => {
                let Behaviour::Refusing(reply) = behaviour else { return None };
                say(stream, reply)?;
            }
            "DATA" => {
                say(stream, "354 send")?;
                let mut message = String::new();
                loop {
                    let line = read_line(stream)?;
                    if line == "." {
                        break;
                    }
                    message.push_str(line.strip_prefix('.').unwrap_or(&line));
                    message.push('\n');
                }
                heard.lock().unwrap().message = message;
                if behaviour == Behaviour::HangingUp {
                    return Some(false);
                }
                say(stream, "250 queued")?;
            }
            "QUIT" => {
                say(stream, "221 bye")?;
                return Some(false);
            }
            _ => say(stream, "250 ok")?,
        }
    }
}

fn serve(socket: TcpStream, behaviour: Behaviour, acceptor: &SslAcceptor, heard: &Mutex<Heard>) -> Option<()> {
    let mut socket = socket;
    if behaviour == Behaviour::Silent {
        std::thread::park();
    }
    if behaviour != Behaviour::Implicit {
        say(&mut socket, "220 fake")?;
        if !converse(&mut socket, heard, false, behaviour)? {
            return Some(());
        }
    }
    let mut secured = acceptor.accept(socket).ok()?;
    if behaviour == Behaviour::Implicit {
        say(&mut secured, "220 fake")?;
    }
    converse(&mut secured, heard, true, behaviour)?;
    Some(())
}

fn fake_smtp(behaviour: Behaviour, acceptor: Arc<SslAcceptor>) -> (u16, Arc<Mutex<Heard>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let heard = Arc::new(Mutex::new(Heard::default()));
    let record = heard.clone();
    std::thread::spawn(move || {
        if let Ok((socket, _)) = listener.accept() {
            serve(socket, behaviour, &acceptor, &record);
        }
    });
    (port, heard)
}

fn values(extra: &[(&str, &str)]) -> HashMap<String, String> {
    let base = [
        ("TIKK_API_PUBLIC_ORIGIN", "https://tikk.test"),
        ("TIKK_API_DB_PATH", "/tmp/unused-api.db"),
        ("TIKK_API_TICKET_SEED", "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc"),
        ("TIKK_API_GOOGLE_CLIENT_ID", "google-client"),
        ("TIKK_API_GOOGLE_CLIENT_SECRET", "google-secret"),
    ];
    base.iter().chain(extra).map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect()
}

const MAIL_VALUES: [(&str, &str); 4] = [
    ("TIKK_API_SMTP_HOST", "127.0.0.1"),
    ("TIKK_API_SMTP_USERNAME", "sender"),
    ("TIKK_API_SMTP_PASSWORD", "synthetic-smtp-password"),
    ("TIKK_API_MAIL_FROM", "tikk <login@tikk.test>"),
];

fn mail() -> LoginMail {
    LoginMail { to: "reader@example.test".into(), code: "482913".into(), link: "https://tikk.test/login#token=synthetic".into(), connecting: Some(LoginProvider::Naver) }
}

fn mailer(behaviour: Behaviour, authority: &Authority, trusted: bool) -> (SmtpMailer, Arc<Mutex<Heard>>) {
    let (port, heard) = fake_smtp(behaviour, authority.acceptor.clone());
    let security = if behaviour == Behaviour::Implicit { "tls" } else { "starttls" };
    (mailer_to(port, security, authority, trusted), heard)
}

fn mailer_to(port: u16, security: &str, authority: &Authority, trusted: bool) -> SmtpMailer {
    let port = port.to_string();
    let mut extra = MAIL_VALUES.to_vec();
    extra.extend([("TIKK_API_SMTP_PORT", port.as_str()), ("TIKK_API_SMTP_SECURITY", security)]);
    let settings = Settings::from_values(&values(&extra)).unwrap().mail.unwrap();
    let mailer = if trusted { SmtpMailer::trusting(&settings.smtp, &authority.root_pem) } else { SmtpMailer::new(&settings.smtp) };
    mailer.unwrap()
}

fn decoded(body: &str, encoding: &str) -> String {
    let bytes = match encoding {
        "base64" => STANDARD.decode(body.split_whitespace().collect::<String>()).unwrap(),
        "quoted-printable" => {
            let joined = body.replace("=\n", "");
            let mut bytes = Vec::new();
            let mut rest = joined.as_bytes();
            while let Some((&first, tail)) = rest.split_first() {
                if first == b'=' && tail.len() >= 2 {
                    bytes.push(u8::from_str_radix(std::str::from_utf8(&tail[..2]).unwrap(), 16).unwrap());
                    rest = &tail[2..];
                } else {
                    bytes.push(first);
                    rest = tail;
                }
            }
            bytes
        }
        _ => body.as_bytes().to_vec(),
    };
    String::from_utf8(bytes).unwrap()
}

fn part(message: &str, content_type: &str) -> String {
    let start = message.find(&format!("Content-Type: {content_type}")).expect("본문 조각");
    let (headers, body) = message[start..].split_once("\n\n").unwrap();
    let encoding = headers.lines().find_map(|line| line.strip_prefix("Content-Transfer-Encoding: ")).unwrap_or("7bit");
    decoded(body.split("\n--").next().unwrap(), encoding)
}

fn subject(message: &str) -> String {
    let unfolded = message.replace("\n ", " ");
    let mut rest = unfolded.lines().find_map(|line| line.strip_prefix("Subject: ")).expect("제목");
    let mut text = String::new();
    let mut after_word = false;
    while let Some((before, encoded)) = rest.split_once("=?utf-8?b?") {
        if !(after_word && before.trim().is_empty()) {
            text.push_str(before);
        }
        let (word, tail) = encoded.split_once("?=").expect("인코딩 단어 끝");
        text.push_str(&String::from_utf8(STANDARD.decode(word).expect("base64")).unwrap());
        rest = tail;
        after_word = true;
    }
    text.push_str(rest);
    text
}

fn assert_delivered(heard: &Heard) {
    assert!(heard.encrypted.iter().any(|line| line.starts_with("AUTH PLAIN ")), "{:?}", heard.encrypted);
    assert!(heard.encrypted.iter().any(|line| line.starts_with("MAIL FROM:<login@tikk.test>")));
    assert!(heard.encrypted.iter().any(|line| line.starts_with("RCPT TO:<reader@example.test>")));
    assert_eq!(subject(&heard.message), "리트레이딩 로그인 482 913");
    for content_type in ["text/plain", "text/html"] {
        let body = part(&heard.message, content_type);
        assert!(body.contains("https://tikk.test/login#token=synthetic"), "{body}");
        assert!(body.contains("482 913") && body.contains("네이버 로그인을 이 이메일의 리트레이딩 계정에 연결"), "{body}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_smtp_mailer_delivers_over_starttls_and_over_implicit_tls() {
    let authority = authority();
    for behaviour in [Behaviour::Starttls, Behaviour::Implicit] {
        let (mailer, heard) = mailer(behaviour, &authority, true);
        mailer.send(mail()).await.unwrap();
        let heard = heard.lock().unwrap();
        assert!(heard.plain.iter().all(|line| line.starts_with("EHLO") || line == "STARTTLS"), "{:?}", heard.plain);
        assert_delivered(&heard);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_smtp_mailer_never_sends_over_plain_text_or_to_an_unverified_server() {
    let authority = authority();
    for (behaviour, trusted) in [(Behaviour::PlainOnly, true), (Behaviour::Starttls, false), (Behaviour::Implicit, false)] {
        let (mailer, heard) = mailer(behaviour, &authority, trusted);
        assert!(mailer.send(mail()).await.is_err());
        let heard = heard.lock().unwrap();
        let said: Vec<&String> = heard.plain.iter().chain(&heard.encrypted).collect();
        assert!(said.iter().all(|line| !line.starts_with("AUTH") && !line.starts_with("MAIL")), "{said:?}");
        assert!(heard.message.is_empty());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_failure_says_whether_the_provider_may_have_counted_the_mail() {
    let authority = authority();
    for (behaviour, trusted, quota) in [
        (Behaviour::PlainOnly, true, Quota::Unused),
        (Behaviour::Starttls, false, Quota::Unused),
        (Behaviour::Implicit, false, Quota::Unused),
        (Behaviour::Refusing("451 4.7.1 try again later"), true, Quota::Unused),
        (Behaviour::Refusing("550 5.1.1 no such mailbox"), true, Quota::MayBeUsed),
        (Behaviour::HangingUp, true, Quota::MayBeUsed),
    ] {
        let (mailer, _) = mailer(behaviour, &authority, trusted);
        assert_eq!(mailer.send(mail()).await.unwrap_err().quota, quota, "{behaviour:?} {trusted}");
    }
    let closed = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let refused = mailer_to(closed, "starttls", &authority, true).send(mail()).await.unwrap_err();
    assert_eq!(refused.quota, Quota::Unused);
}

#[tokio::test(start_paused = true)]
async fn a_server_that_never_answers_keeps_the_slot() {
    let authority = authority();
    let (mailer, _) = mailer(Behaviour::Silent, &authority, true);
    assert_eq!(mailer.send(mail()).await.unwrap_err().quota, Quota::MayBeUsed);
}

#[test]
fn mail_settings_are_off_without_a_host_and_refuse_to_start_when_incomplete() {
    assert!(Settings::from_values(&values(&[])).unwrap().mail.is_none());
    assert!(Settings::from_values(&values(&MAIL_VALUES[1..])).unwrap().mail.is_none());

    let complete = Settings::from_values(&values(&MAIL_VALUES)).unwrap().mail.unwrap();
    assert_eq!((complete.smtp.port, complete.smtp.security, complete.daily_limit), (587, SmtpSecurity::Starttls, 300));
    assert!(!format!("{complete:?}").contains("synthetic-smtp-password"));

    for missing in ["TIKK_API_SMTP_USERNAME", "TIKK_API_SMTP_PASSWORD", "TIKK_API_MAIL_FROM"] {
        let mut incomplete = values(&MAIL_VALUES);
        incomplete.remove(missing);
        let refused = Settings::from_values(&incomplete).err().expect("시작 실패").to_string();
        assert!(refused.contains(missing), "{refused}");
    }
    for (name, value) in [("TIKK_API_SMTP_SECURITY", "none"), ("TIKK_API_SMTP_SECURITY", "plain"), ("TIKK_API_SMTP_PORT", "0"), ("TIKK_API_MAIL_DAILY_LIMIT", "0"), ("TIKK_API_MAIL_FROM", "not-an-address")] {
        let mut wrong = values(&MAIL_VALUES);
        wrong.insert(name.to_owned(), value.to_owned());
        assert!(Settings::from_values(&wrong).is_err(), "{name}={value}");
    }
}
