use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::PathBuf;

use domain::KstTime;

use super::auth::{AuthError, KiwoomAuth, TokenGen, format_kst_datetime};
use super::private_file::{FileError, PrivateFile, parse_stamped};
use super::token_file::Saved;
use super::wire::{TokenResponse, parse_kst_datetime};
use browser_contract::KiwoomEnvironment;
use kiwoom_core::secret::Secret;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileToken {
    pub value: Secret<String>,
    pub issued_at: KstTime,
    pub expires_at: KstTime,
}

impl FileToken {
    pub fn usable_at(&self, now: KstTime) -> bool {
        now < self.expires_at
    }

    pub fn adopt(&self, auth: &KiwoomAuth, now: KstTime) -> Result<TokenGen, AuthError> {
        auth.record_issued(TokenResponse { token: self.value.expose().clone(), expires_dt: format_kst_datetime(self.expires_at) }, now)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenChange {
    Unchanged,
    Replaced(Option<FileToken>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    inode: u64,
    length: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Stamp {
    fn of(metadata: &std::fs::Metadata) -> Stamp {
        Stamp {
            inode: metadata.ino(),
            length: metadata.len(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        }
    }
}

pub struct TokenFileWatch {
    file: PrivateFile,
    credential: String,
    seen: Option<Option<Stamp>>,
}

impl TokenFileWatch {
    pub fn new(path: PathBuf, credential: String) -> TokenFileWatch {
        TokenFileWatch { file: PrivateFile::new(path), credential, seen: None }
    }

    pub fn poll(&mut self) -> Result<TokenChange, FileError> {
        let read = self.read_if_changed();
        if read.is_err() {
            self.seen = None;
        }
        read
    }

    fn read_if_changed(&mut self) -> Result<TokenChange, FileError> {
        let Some((mut file, metadata)) = self.file.open_read_only()? else {
            return Ok(self.settle(None, None));
        };
        let stamp = Stamp::of(&metadata);
        if self.seen == Some(Some(stamp)) {
            return Ok(TokenChange::Unchanged);
        }
        let mut text = String::new();
        file.read_to_string(&mut text).map_err(|e| self.file.error(e))?;
        let token = self.token_in(&text)?;
        Ok(self.settle(Some(stamp), token))
    }

    fn settle(&mut self, stamp: Option<Stamp>, token: Option<FileToken>) -> TokenChange {
        if stamp.is_none() && self.seen == Some(None) {
            return TokenChange::Unchanged;
        }
        self.seen = Some(stamp);
        TokenChange::Replaced(token)
    }

    fn token_in(&self, text: &str) -> Result<Option<FileToken>, FileError> {
        let (environment, saved): (_, Saved) = parse_stamped(text).map_err(|e| self.file.error(format_args!("JSON {:?} 오류, {}번째 줄", e.classify(), e.line())))?;
        if environment != KiwoomEnvironment::Real {
            return Err(self.file.error_for_other_environment(environment, KiwoomEnvironment::Real));
        }
        let Some(token) = saved.token else { return Ok(None) };
        if saved.credential.as_deref() != Some(self.credential.as_str()) {
            return Err(self.file.error("다른 앱키로 받은 토큰이라 쓰지 않습니다"));
        }
        let expires_at = parse_kst_datetime(&token.expires_dt).ok_or_else(|| self.file.error("토큰 만료 시각을 읽지 못했습니다"))?;
        Ok(Some(FileToken { value: Secret::new(token.value), issued_at: KstTime::from_unix(token.issued_at), expires_at }))
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::kiwoom::token_file::testing::temp_token_file;
    use crate::kiwoom::token_file::{SavedToken, TokenFile, credential_id};

    const APP_KEY: &str = "FAKE-APPKEY-watch-1";

    fn saved(value: &str, issued_at: i64) -> Saved {
        Saved {
            credential: Some(credential_id(APP_KEY)),
            token: Some(SavedToken { value: value.into(), expires_dt: "20261202200500".into(), issued_at }),
            last_request_at: issued_at,
            ..Saved::default()
        }
    }

    fn watch_of(file: &TokenFile) -> TokenFileWatch {
        TokenFileWatch::new(file.path().to_owned(), credential_id(APP_KEY))
    }

    fn replaced_value(change: TokenChange) -> Option<String> {
        match change {
            TokenChange::Replaced(token) => token.map(|token| token.value.expose().clone()),
            TokenChange::Unchanged => panic!("바뀐 것으로 읽어야 한다"),
        }
    }

    #[test]
    fn a_missing_file_reads_as_no_token_once_and_creates_nothing() {
        let (_dir, _lock, file) = temp_token_file();
        let mut watch = watch_of(&file);
        assert_eq!(watch.poll(), Ok(TokenChange::Replaced(None)));
        assert_eq!(watch.poll(), Ok(TokenChange::Unchanged));
        assert!(!file.path().parent().unwrap().exists(), "읽기 전용이라 폴더를 만들지 않는다");
    }

    #[test]
    fn the_token_the_lock_holder_writes_is_read_without_the_lock_and_reread_only_when_replaced() {
        let (_dir, _lock, file) = temp_token_file();
        file.save(&saved("FAKE-TOKEN-watch-1", 1_764_500_000)).unwrap();
        let before = std::fs::read(file.path()).unwrap();
        let mut watch = watch_of(&file);

        let TokenChange::Replaced(Some(token)) = watch.poll().unwrap() else { panic!("토큰을 읽어야 한다") };
        assert_eq!(token.value.expose(), "FAKE-TOKEN-watch-1");
        assert_eq!(token.issued_at, KstTime::from_unix(1_764_500_000));
        assert_eq!(token.expires_at, parse_kst_datetime("20261202200500").unwrap());
        assert!(token.usable_at(parse_kst_datetime("20261202200459").unwrap()));
        assert!(!token.usable_at(token.expires_at));
        let auth = KiwoomAuth::keyless(None);
        let now = parse_kst_datetime("20261202090000").unwrap();
        token.adopt(&auth, now).unwrap();
        let (adopted, _) = auth.current(now).expect("키 없는 인증이 그 토큰을 쓴다");
        assert_eq!(adopted.expose(), "FAKE-TOKEN-watch-1");
        assert_eq!(auth.token_expires_at(), Some(token.expires_at));
        assert_eq!(watch.poll(), Ok(TokenChange::Unchanged));
        assert_eq!(std::fs::read(file.path()).unwrap(), before, "읽기만 하고 쓰지 않는다");

        file.save(&saved("FAKE-TOKEN-watch-2", 1_764_586_000)).unwrap();
        assert_eq!(replaced_value(watch.poll().unwrap()).as_deref(), Some("FAKE-TOKEN-watch-2"));
        assert_eq!(watch.poll(), Ok(TokenChange::Unchanged));

        file.save(&Saved { token: None, ..saved("FAKE-TOKEN-watch-2", 1_764_586_000) }).unwrap();
        assert_eq!(watch.poll(), Ok(TokenChange::Replaced(None)));
    }

    #[test]
    fn a_removed_file_after_a_token_reads_as_no_token() {
        let (_dir, _lock, file) = temp_token_file();
        file.save(&saved("FAKE-TOKEN-watch-3", 10)).unwrap();
        let mut watch = watch_of(&file);
        assert_eq!(replaced_value(watch.poll().unwrap()).as_deref(), Some("FAKE-TOKEN-watch-3"));
        std::fs::remove_file(file.path()).unwrap();
        assert_eq!(watch.poll(), Ok(TokenChange::Replaced(None)));
    }

    #[test]
    fn a_token_from_another_app_key_or_environment_is_an_error_without_the_token() {
        let (_dir, lock, file) = temp_token_file();
        file.save(&Saved { credential: Some(credential_id("FAKE-APPKEY-other")), ..saved("FAKE-TOKEN-other", 10) }).unwrap();
        let error = watch_of(&file).poll().unwrap_err().to_string();
        assert!(error.contains("다른 앱키") && !error.contains("FAKE-"), "{error}");

        let mock = TokenFile::new(file.path().to_owned(), &lock).with_environment(KiwoomEnvironment::Mock);
        std::fs::remove_file(file.path()).unwrap();
        mock.save(&saved("FAKE-TOKEN-mock", 10)).unwrap();
        let error = watch_of(&file).poll().unwrap_err().to_string();
        assert!(error.contains("mock") && !error.contains("FAKE-"), "{error}");
    }

    #[test]
    fn a_file_others_can_read_is_refused_until_it_is_private_again() {
        let (_dir, _lock, file) = temp_token_file();
        file.save(&saved("FAKE-TOKEN-mode", 10)).unwrap();
        let mut watch = watch_of(&file);
        std::fs::set_permissions(file.path(), std::fs::Permissions::from_mode(0o644)).unwrap();
        let error = watch.poll().unwrap_err().to_string();
        assert!(error.contains("chmod 600") && !error.contains("FAKE-"), "{error}");
        assert_eq!(std::fs::metadata(file.path()).unwrap().permissions().mode() & 0o777, 0o644, "권한을 고치지 않는다");

        std::fs::set_permissions(file.path(), std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(replaced_value(watch.poll().unwrap()).as_deref(), Some("FAKE-TOKEN-mode"));
    }

    #[test]
    fn a_broken_file_is_an_error_without_its_contents() {
        let (_dir, _lock, file) = temp_token_file();
        file.save(&saved("FAKE-TOKEN-broken", 10)).unwrap();
        std::fs::write(file.path(), "{\"token\": \"FAKE-TOKEN-broken\"").unwrap();
        let error = watch_of(&file).poll().unwrap_err().to_string();
        assert!(error.contains("token.json") && !error.contains("FAKE-"), "{error}");
    }
}
