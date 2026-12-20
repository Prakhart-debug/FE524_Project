CREATE TABLE IF NOT EXISTS demo_visits (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    opened_at timestamptz NOT NULL,
    ip inet NOT NULL,
    city text,
    region text,
    country text
);

CREATE INDEX IF NOT EXISTS demo_visits_opened_at_idx
    ON demo_visits (opened_at DESC, id DESC);
