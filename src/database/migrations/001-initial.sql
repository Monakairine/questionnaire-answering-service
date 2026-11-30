CREATE TABLE knowledge_versions (
  id text PRIMARY KEY,
  corpus jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  knowledge_version text NOT NULL REFERENCES knowledge_versions(id),
  filename text NOT NULL,
  model text NOT NULL,
  k integer NOT NULL CHECK (k > 0 AND k <= 100),
  total integer NOT NULL CHECK (total >= 0),
  completed integer NOT NULL DEFAULT 0 CHECK (completed >= 0 AND completed <= total),
  question_errors integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'completed_with_errors', 'failed')),
  claim_token uuid,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_queue ON jobs(created_at) WHERE status = 'queued';
CREATE TABLE question_results (
  job_id uuid NOT NULL REFERENCES jobs(id),
  position integer NOT NULL CHECK (position >= 0),
  answer jsonb NOT NULL,
  trace jsonb NOT NULL,
  PRIMARY KEY (job_id, position)
);
