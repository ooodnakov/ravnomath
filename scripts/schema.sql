CREATE TABLE IF NOT EXISTS homework (id text PRIMARY KEY, title text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS submissions (id text PRIMARY KEY, homework_id text NOT NULL REFERENCES homework(id), answers jsonb NOT NULL, results jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
