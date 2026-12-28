ALTER TABLE community_chat_messages ADD COLUMN image_id TEXT REFERENCES community_images(id) ON DELETE SET NULL;
ALTER TABLE community_chat_messages ADD COLUMN has_image INTEGER NOT NULL DEFAULT 0 CHECK (has_image IN (0, 1));

CREATE UNIQUE INDEX idx_community_chat_image ON community_chat_messages(image_id) WHERE image_id IS NOT NULL;
