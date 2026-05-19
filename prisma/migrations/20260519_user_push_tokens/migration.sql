-- Tabla de tokens FCM para push notifications (Android/iOS)
CREATE TABLE IF NOT EXISTS user_push_tokens (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  token       TEXT NOT NULL UNIQUE,
  platform    VARCHAR(16) NOT NULL DEFAULT 'android',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_user_push_tokens_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_push_tokens_user_id ON user_push_tokens(user_id);
