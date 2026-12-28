ALTER TABLE community_reports ADD COLUMN target_author_account TEXT;
ALTER TABLE community_reports ADD COLUMN target_author_name TEXT;

UPDATE community_reports SET (target_author_account, target_author_name) = (SELECT author_account, author_name_snapshot FROM community_posts WHERE id = community_reports.target_id) WHERE target_kind = 'post';
UPDATE community_reports SET (target_author_account, target_author_name) = (SELECT author_account, author_name_snapshot FROM community_comments WHERE id = community_reports.target_id) WHERE target_kind = 'comment';
UPDATE community_reports SET (target_author_account, target_author_name) = (SELECT account_id, author_name_snapshot FROM community_chat_messages WHERE CAST(id AS TEXT) = community_reports.target_id) WHERE target_kind = 'chat';
