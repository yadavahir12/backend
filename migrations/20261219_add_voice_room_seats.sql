CREATE TABLE IF NOT EXISTS voice_room_seats (
  group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  seat_number SMALLINT NOT NULL CHECK (seat_number BETWEEN 1 AND 8),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  socket_id TEXT NOT NULL,
  muted BOOLEAN NOT NULL DEFAULT true,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '45 seconds'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, seat_number),
  UNIQUE (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS voice_room_seats_expiry_idx ON voice_room_seats(expires_at);