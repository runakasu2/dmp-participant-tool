BEGIN;

-- Only the newest attempt for a provider key may replace its last successful roster.
CREATE TABLE IF NOT EXISTS walk_in_roster_attempts (
  shop_id varchar(100) NOT NULL,
  event_id varchar(100) NOT NULL,
  seq varchar(100) NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  status text NOT NULL CHECK (status IN ('pending','ready','failed')),
  PRIMARY KEY (shop_id,event_id,seq)
);

CREATE TABLE IF NOT EXISTS walk_in_predictions (
  event_year integer NOT NULL CHECK (event_year BETWEEN 1900 AND 9999),
  shop_id varchar(100) NOT NULL,
  event_id varchar(100) NOT NULL,
  seq varchar(100) NOT NULL,
  event_date date NOT NULL CHECK (extract(year FROM event_date)=event_year),
  format text,
  roster jsonb NOT NULL CHECK (jsonb_typeof(roster)='array'),
  roster_revision integer NOT NULL CHECK (roster_revision > 0),
  roster_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  selected_ids text[] NOT NULL DEFAULT '{}',
  filters jsonb,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_at timestamptz,
  updated_by bigint REFERENCES auth_accounts(id),
  PRIMARY KEY (event_year,shop_id,event_id,seq)
);

CREATE TABLE IF NOT EXISTS walk_in_confirmations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_year integer NOT NULL,
  shop_id varchar(100) NOT NULL,
  event_id varchar(100) NOT NULL,
  seq varchar(100) NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_by bigint NOT NULL REFERENCES auth_accounts(id),
  roster_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL,
  FOREIGN KEY (event_year,shop_id,event_id,seq)
    REFERENCES walk_in_predictions(event_year,shop_id,event_id,seq)
);
CREATE INDEX IF NOT EXISTS walk_in_confirmation_latest
  ON walk_in_confirmations(event_year,shop_id,event_id,seq,id DESC);

-- Official observations are independent of the predictions and the legacy upsert-only results.
CREATE TABLE IF NOT EXISTS walk_in_official_results (
  event_year integer NOT NULL CHECK (event_year BETWEEN 1900 AND 9999),
  shop_id varchar(100) NOT NULL,
  event_id varchar(100) NOT NULL,
  seq varchar(100) NOT NULL,
  observed_at timestamptz NOT NULL,
  seen_results boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('pending','failed','incomplete','complete')),
  verified_at timestamptz,
  verified_by bigint REFERENCES auth_accounts(id),
  roster jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(roster)='array'),
  PRIMARY KEY (event_year,shop_id,event_id,seq)
);

CREATE INDEX IF NOT EXISTS walk_in_events_date ON events(event_date);
COMMIT;
