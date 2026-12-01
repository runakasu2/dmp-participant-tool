BEGIN;
SELECT pg_advisory_xact_lock(701946221);
CREATE TABLE IF NOT EXISTS auth_accounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dmp_id text NOT NULL UNIQUE CHECK (dmp_id ~ '^[0-9]{1,50}$'),
  handle_name text NOT NULL CHECK (char_length(handle_name) BETWEEN 1 AND 100),
  role text NOT NULL CHECK (role IN ('admin', 'user')),
  active boolean NOT NULL DEFAULT true,
  must_change boolean NOT NULL DEFAULT true,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE TABLE IF NOT EXISTS auth_permissions (
  account_id bigint NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
  feature text NOT NULL,
  can_edit boolean NOT NULL DEFAULT false,
  PRIMARY KEY (account_id, feature)
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash text PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_sessions_account_idx ON auth_sessions(account_id);
CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions(expires_at);
CREATE TABLE IF NOT EXISTS auth_login_limits (
  key text PRIMARY KEY,
  attempts integer NOT NULL CHECK (attempts > 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_login_limits_expiry_idx ON auth_login_limits(expires_at);
CREATE TABLE IF NOT EXISTS auth_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id bigint REFERENCES auth_accounts(id),
  operation text NOT NULL,
  target text,
  success boolean NOT NULL,
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_audit_date_idx ON auth_audit(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS auth_audit_actor_idx ON auth_audit(actor_id, created_at DESC);
COMMIT;
