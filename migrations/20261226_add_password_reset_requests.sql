ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone_number TEXT,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auth_token_version INTEGER NOT NULL DEFAULT 0 CHECK (auth_token_version >= 0);

CREATE TABLE IF NOT EXISTS password_reset_requests (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  username TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'completed')),
  request_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  temporary_password_generated_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS password_reset_rate_limits (
  key_hash TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS password_reset_requests_created_idx ON password_reset_requests(request_date DESC);
CREATE INDEX IF NOT EXISTS password_reset_requests_status_created_idx ON password_reset_requests(status, request_date DESC);
CREATE INDEX IF NOT EXISTS password_reset_rate_limits_updated_idx ON password_reset_rate_limits(updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS password_reset_requests_pending_identity_idx
  ON password_reset_requests(lower(username), phone_number) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS password_reset_requests_approved_user_idx
  ON password_reset_requests(user_id) WHERE status = 'approved' AND user_id IS NOT NULL;
