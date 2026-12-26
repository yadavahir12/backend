ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'users'::regclass
      AND conname = 'users_phone_verified_requires_number'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_phone_verified_requires_number
      CHECK (NOT phone_verified OR phone_number IS NOT NULL);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS users_phone_verification_idx
  ON users(phone_verified, created_at DESC) WHERE phone_number IS NOT NULL;
