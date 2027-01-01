CREATE TABLE IF NOT EXISTS direct_conversations (
  id UUID PRIMARY KEY,
  user_a_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (user_a_id < user_b_id),
  UNIQUE (user_a_id, user_b_id)
);

CREATE TABLE IF NOT EXISTS direct_conversation_participants (
  conversation_id UUID NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);

CREATE OR REPLACE FUNCTION enforce_direct_conversation_participant_pair() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  conversation_users RECORD;
BEGIN
  SELECT user_a_id, user_b_id INTO conversation_users
  FROM direct_conversations WHERE id = NEW.conversation_id;
  IF NOT FOUND OR (
    NEW.user_id <> conversation_users.user_a_id
    AND NEW.user_id <> conversation_users.user_b_id
  ) THEN
    RAISE EXCEPTION 'DIRECT_PARTICIPANT_NOT_IN_PAIR';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS direct_conversation_participant_pair ON direct_conversation_participants;
CREATE TRIGGER direct_conversation_participant_pair
  BEFORE INSERT OR UPDATE OF conversation_id, user_id ON direct_conversation_participants
  FOR EACH ROW EXECUTE FUNCTION enforce_direct_conversation_participant_pair();

CREATE OR REPLACE FUNCTION enforce_exactly_two_direct_conversation_participants() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_conversation_id UUID;
  participant_count INTEGER;
  pair_member_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'direct_conversations' THEN
    target_conversation_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    target_conversation_id := OLD.conversation_id;
  ELSE
    target_conversation_id := NEW.conversation_id;
  END IF;

  SELECT count(*), count(*) FILTER (
    WHERE p.user_id = c.user_a_id OR p.user_id = c.user_b_id
  )
  INTO participant_count, pair_member_count
  FROM direct_conversations c
  LEFT JOIN direct_conversation_participants p ON p.conversation_id = c.id
  WHERE c.id = target_conversation_id
  GROUP BY c.id;

  IF EXISTS (SELECT 1 FROM direct_conversations WHERE id = target_conversation_id)
     AND (participant_count <> 2 OR pair_member_count <> 2) THEN
    RAISE EXCEPTION 'DIRECT_CONVERSATION_REQUIRES_TWO_PARTICIPANTS';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS direct_conversation_exact_participants ON direct_conversations;
CREATE CONSTRAINT TRIGGER direct_conversation_exact_participants
  AFTER INSERT OR UPDATE ON direct_conversations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION enforce_exactly_two_direct_conversation_participants();

DROP TRIGGER IF EXISTS direct_participants_exact_count ON direct_conversation_participants;
CREATE CONSTRAINT TRIGGER direct_participants_exact_count
  AFTER INSERT OR UPDATE OR DELETE ON direct_conversation_participants
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION enforce_exactly_two_direct_conversation_participants();

CREATE INDEX IF NOT EXISTS direct_conversation_participants_user_idx
  ON direct_conversation_participants(user_id, conversation_id);

CREATE TABLE IF NOT EXISTS direct_messages (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES users(id),
  client_message_id UUID NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  reply_to_message_id UUID,
  CHECK (length(text) <= 2000),
  CHECK (read_at IS NULL OR delivered_at IS NOT NULL),
  UNIQUE (id, conversation_id),
  UNIQUE (sender_id, client_message_id),
  FOREIGN KEY (reply_to_message_id, conversation_id)
    REFERENCES direct_messages(id, conversation_id)
);

CREATE INDEX IF NOT EXISTS direct_messages_conversation_created_idx
  ON direct_messages(conversation_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS direct_messages_unread_idx
  ON direct_messages(conversation_id, read_at) WHERE read_at IS NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS direct_message_attachments (
  id UUID PRIMARY KEY,
  message_id UUID NOT NULL UNIQUE,
  conversation_id UUID NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 1048576),
  content BYTEA NOT NULL,
  CHECK (octet_length(content) = byte_size),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (message_id, conversation_id)
    REFERENCES direct_messages(id, conversation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS direct_message_attachments_conversation_idx
  ON direct_message_attachments(conversation_id, id);
