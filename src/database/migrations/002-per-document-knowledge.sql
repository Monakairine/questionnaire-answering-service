-- One row per Markdown file and content hash. Rows are never updated: a changed file is a new row,
-- so a version that points at the old row still returns the text its jobs were answered from.
CREATE TABLE knowledge_documents (
  name text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  title text,
  -- The `Status` header verbatim; null when the file has none (treated as Current).
  status text,
  effective text,
  replaced_by text,
  citable boolean NOT NULL,
  warnings jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (name, sha256)
);
-- Sections are stored only for citable documents, so archived text never enters this table.
CREATE TABLE knowledge_sections (
  document_name text NOT NULL,
  document_sha256 text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  heading text NOT NULL,
  text text NOT NULL,
  id text GENERATED ALWAYS AS (document_name || '#' || heading) STORED,
  PRIMARY KEY (document_name, document_sha256, position),
  FOREIGN KEY (document_name, document_sha256) REFERENCES knowledge_documents(name, sha256)
);
CREATE TABLE knowledge_version_documents (
  version_id text NOT NULL REFERENCES knowledge_versions(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 0),
  document_name text NOT NULL,
  document_sha256 text NOT NULL,
  PRIMARY KEY (version_id, position),
  UNIQUE (version_id, document_name),
  FOREIGN KEY (document_name, document_sha256) REFERENCES knowledge_documents(name, sha256)
);
-- Versions ingested before this migration keep their JSON snapshot so their jobs still load.
ALTER TABLE knowledge_versions ALTER COLUMN corpus DROP NOT NULL;
