use super::session_cache::Forget;
use super::sqlite::{SqliteStore, account_id, corrupt};
use super::sqlite_writer::Verdict;
use crate::community::policy::validate_nickname;
use contract::ticket::AccountId;

const DISPLAY_NAME_DOCUMENTS: &str = "SELECT d.account_id, d.body FROM documents d JOIN accounts a ON a.id = d.account_id WHERE d.kind = 'settings' AND d.id = 'main' AND d.deleted = 0 AND a.chosen_nickname IS NULL AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = d.account_id)";

const RENAME_AUTHORED: [&str; 4] = [
    "UPDATE community_chat_messages SET author_name_snapshot = $2 WHERE account_id = $1",
    "UPDATE community_posts SET author_name_snapshot = $2 WHERE author_account = $1",
    "UPDATE community_comments SET author_name_snapshot = $2 WHERE author_account = $1",
    "UPDATE community_reports SET target_author_name = $2 WHERE target_author_account = $1",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Existing {
    Replace,
    Keep,
}

fn display_name_of(body: &str) -> Option<String> {
    let state: serde_json::Value = serde_json::from_str(body).ok()?;
    validate_nickname(state.get("profile")?.get("displayName")?.as_str()?).ok()
}

impl SqliteStore {
    pub(crate) async fn set_chosen_nickname(&self, account: AccountId, nickname: String) -> Result<(), sqlx::Error> {
        self.write_chosen_nickname(account, nickname, Existing::Replace).await
    }

    pub(super) async fn carry_over_display_names(&self) -> Result<(), sqlx::Error> {
        let documents: Vec<(Vec<u8>, String)> = sqlx::query_as(DISPLAY_NAME_DOCUMENTS).fetch_all(&self.readers).await?;
        for (owner, body) in documents {
            if let Some(nickname) = display_name_of(&body) {
                let account = account_id(owner).ok_or_else(|| corrupt("documents.account_id"))?;
                self.write_chosen_nickname(account, nickname, Existing::Keep).await?;
            }
        }
        Ok(())
    }

    async fn write_chosen_nickname(&self, account: AccountId, nickname: String, existing: Existing) -> Result<(), sqlx::Error> {
        self.synced(move |connection| {
            Box::pin(async move {
                let written = sqlx::query("UPDATE accounts SET chosen_nickname = $2 WHERE id = $1 AND ($3 OR chosen_nickname IS NULL) AND NOT EXISTS (SELECT 1 FROM account_closures c WHERE c.account_id = accounts.id)")
                    .bind(account.as_bytes().as_slice())
                    .bind(&nickname)
                    .bind(existing == Existing::Replace)
                    .execute(&mut *connection)
                    .await?
                    .rows_affected();
                if written == 0 {
                    return Ok(Verdict::Rollback(()));
                }
                let key = account.to_base64url();
                for statement in RENAME_AUTHORED {
                    sqlx::query(statement).bind(&key).bind(&nickname).execute(&mut *connection).await?;
                }
                Ok(Verdict::CommitAndForget((), Forget::Account(account)))
            })
        })
        .await
    }
}
