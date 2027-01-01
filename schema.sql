CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS users (id UUID PRIMARY KEY, username TEXT UNIQUE NOT NULL, email TEXT UNIQUE, mobile_number TEXT, password_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', role TEXT NOT NULL DEFAULT 'user', last_seen_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mobile_number TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_mobile_number_unique_idx ON users(mobile_number);
CREATE TABLE IF NOT EXISTS profiles (user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, display_name TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '', avatar_url TEXT, level INTEGER NOT NULL DEFAULT 1, experience INTEGER NOT NULL DEFAULT 0, privacy JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS coin_wallets (user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS coin_transactions (id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id), type TEXT NOT NULL, amount INTEGER NOT NULL, balance_before INTEGER NOT NULL, balance_after INTEGER NOT NULL, reference_type TEXT, reference_id TEXT, description TEXT NOT NULL DEFAULT '', idempotency_key TEXT UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS diamond_wallets (user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS diamond_transactions (id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, type TEXT NOT NULL CHECK (type = 'GAME_WIN'), amount BIGINT NOT NULL CHECK (amount > 0), balance_before BIGINT NOT NULL CHECK (balance_before >= 0), balance_after BIGINT NOT NULL CHECK (balance_after = balance_before + amount), reference_type TEXT NOT NULL, reference_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (user_id, type, reference_type, reference_id));
CREATE INDEX IF NOT EXISTS diamond_transactions_user_created_idx ON diamond_transactions(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS coin_packages (id UUID PRIMARY KEY, amount_inr INTEGER NOT NULL, coin_amount INTEGER NOT NULL, display_order INTEGER NOT NULL, is_active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS groups (id UUID PRIMARY KEY, name TEXT NOT NULL, icon_url TEXT, owner_id UUID NOT NULL REFERENCES users(id), visibility TEXT NOT NULL DEFAULT 'public', status TEXT NOT NULL DEFAULT 'active', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS group_members (group_id UUID REFERENCES groups(id) ON DELETE CASCADE, user_id UUID REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', last_read_message_id UUID, joined_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (group_id, user_id));
CREATE TABLE IF NOT EXISTS voice_room_seats (group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE, seat_number SMALLINT NOT NULL CHECK (seat_number BETWEEN 1 AND 8), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, socket_id TEXT NOT NULL, muted BOOLEAN NOT NULL DEFAULT true, expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '45 seconds'), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (group_id, seat_number), UNIQUE (group_id, user_id));
CREATE TABLE IF NOT EXISTS messages (id UUID PRIMARY KEY, group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE, sender_id UUID NOT NULL REFERENCES users(id), text TEXT NOT NULL, emoji TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), deleted_at TIMESTAMPTZ, reply_to_message_id UUID CONSTRAINT messages_reply_to_message_id_fkey REFERENCES messages(id) ON DELETE SET NULL);
CREATE UNIQUE INDEX IF NOT EXISTS messages_id_group_idx ON messages(id, group_id);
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
CREATE TABLE IF NOT EXISTS follows (follower_id UUID REFERENCES users(id) ON DELETE CASCADE, following_id UUID REFERENCES users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (follower_id, following_id), CHECK (follower_id <> following_id));
CREATE TABLE IF NOT EXISTS achievements (id UUID PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT NOT NULL, criteria JSONB NOT NULL DEFAULT '{}'::jsonb, is_active BOOLEAN NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS user_achievements (user_id UUID REFERENCES users(id) ON DELETE CASCADE, achievement_id UUID REFERENCES achievements(id) ON DELETE CASCADE, unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(), progress INTEGER NOT NULL DEFAULT 100, PRIMARY KEY (user_id, achievement_id));
CREATE TABLE IF NOT EXISTS game_rounds (id UUID PRIMARY KEY, round_number BIGINT UNIQUE NOT NULL, status TEXT NOT NULL, start_time TIMESTAMPTZ NOT NULL, end_time TIMESTAMPTZ NOT NULL, result TEXT, result_generated_at TIMESTAMPTZ, paused_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION prevent_finalized_game_result_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.result IS NOT NULL AND (
    NEW.result IS DISTINCT FROM OLD.result
    OR NEW.result_generated_at IS DISTINCT FROM OLD.result_generated_at
  ) THEN
    RAISE EXCEPTION 'FINALIZED_GAME_RESULT_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS game_round_result_immutable ON game_rounds;
CREATE TRIGGER game_round_result_immutable
  BEFORE UPDATE ON game_rounds
  FOR EACH ROW EXECUTE FUNCTION prevent_finalized_game_result_update();
CREATE TABLE IF NOT EXISTS game_predictions (id UUID PRIMARY KEY, user_id UUID REFERENCES users(id), round_id UUID REFERENCES game_rounds(id), selected_color TEXT NOT NULL, virtual_coin_amount INTEGER NOT NULL CHECK (virtual_coin_amount > 0), status TEXT NOT NULL DEFAULT 'pending', reward INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (user_id, round_id));
CREATE TABLE IF NOT EXISTS leaderboard_seasons (id UUID PRIMARY KEY, name TEXT NOT NULL, starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, status TEXT NOT NULL DEFAULT 'active');
CREATE TABLE IF NOT EXISTS notifications (id UUID PRIMARY KEY, user_id UUID REFERENCES users(id) ON DELETE CASCADE, type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, read_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS android_device_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL CHECK (platform = 'android'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS android_game_result_notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  round_id UUID NOT NULL REFERENCES game_rounds(id) ON DELETE CASCADE,
  result TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, round_id)
);
CREATE TABLE IF NOT EXISTS audit_events (id UUID PRIMARY KEY, actor_id UUID REFERENCES users(id), action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messages_group_created_idx ON messages(group_id, created_at);
CREATE INDEX IF NOT EXISTS voice_room_seats_expiry_idx ON voice_room_seats(expires_at);
CREATE INDEX IF NOT EXISTS predictions_round_idx ON game_predictions(round_id);
CREATE INDEX IF NOT EXISTS notifications_user_read_idx ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS android_device_tokens_user_id_idx ON android_device_tokens(user_id);
CREATE INDEX IF NOT EXISTS android_game_result_notification_outbox_pending_idx
  ON android_game_result_notification_outbox(available_at, created_at)
  WHERE status IN ('pending', 'processing');
