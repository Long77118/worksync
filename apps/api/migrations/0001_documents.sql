CREATE TABLE worksync_documents (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object'),
  PRIMARY KEY (collection, id)
) WITHOUT ROWID;

CREATE TABLE worksync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CONSTRAINT worksync_revision_conflict CHECK (revision >= 0),
  imported_digest TEXT
);
INSERT INTO worksync_state (id, revision) VALUES (1, 0);

CREATE INDEX ws_date ON worksync_documents (collection, json_extract(body, '$.date'))
  WHERE json_type(body, '$.date') IS NOT NULL;
CREATE INDEX ws_user ON worksync_documents (collection, json_extract(body, '$.userId'), json_extract(body, '$.date'))
  WHERE json_type(body, '$.userId') IS NOT NULL;
CREATE INDEX ws_user_created ON worksync_documents (collection, json_extract(body, '$.userId'), json_extract(body, '$.createdAt'))
  WHERE json_type(body, '$.userId') IS NOT NULL AND json_type(body, '$.createdAt') IS NOT NULL;
CREATE INDEX ws_created ON worksync_documents (collection, json_extract(body, '$.createdAt'))
  WHERE json_type(body, '$.createdAt') IS NOT NULL;
CREATE INDEX ws_at ON worksync_documents (collection, json_extract(body, '$.at'))
  WHERE json_type(body, '$.at') IS NOT NULL;
CREATE INDEX ws_action_at ON worksync_documents (collection, json_extract(body, '$.action'), json_extract(body, '$.at'))
  WHERE json_type(body, '$.action') IS NOT NULL AND json_type(body, '$.at') IS NOT NULL;
CREATE INDEX ws_state ON worksync_documents (collection, json_extract(body, '$.state'))
  WHERE json_type(body, '$.state') IS NOT NULL;
CREATE INDEX ws_status ON worksync_documents (collection, json_extract(body, '$.status'))
  WHERE json_type(body, '$.status') IS NOT NULL;
CREATE INDEX ws_role ON worksync_documents (collection, json_extract(body, '$.role'))
  WHERE json_type(body, '$.role') IS NOT NULL;
CREATE INDEX ws_rotation_next ON worksync_documents (collection, json_extract(body, '$.nextRunOn'))
  WHERE json_type(body, '$.nextRunOn') IS NOT NULL;
CREATE INDEX ws_shift_start ON worksync_documents (collection, json_extract(body, '$.startsAt'))
  WHERE json_type(body, '$.startsAt') IS NOT NULL;
CREATE INDEX ws_shift_end ON worksync_documents (collection, json_extract(body, '$.endsAt'))
  WHERE json_type(body, '$.endsAt') IS NOT NULL;
CREATE INDEX ws_notif_next ON worksync_documents (collection, json_extract(body, '$.nextAt'))
  WHERE json_type(body, '$.nextAt') IS NOT NULL;
CREATE INDEX ws_notif_due ON worksync_documents (collection, json_extract(body, '$.dueAt'))
  WHERE json_type(body, '$.dueAt') IS NOT NULL;
CREATE INDEX ws_updated ON worksync_documents (collection, json_extract(body, '$.updatedAt'))
  WHERE json_type(body, '$.updatedAt') IS NOT NULL;
CREATE INDEX ws_challenge_expiry ON worksync_documents (collection, json_extract(body, '$.expiresAt'))
  WHERE json_type(body, '$.expiresAt') IS NOT NULL;
CREATE INDEX ws_fingerprint_expiry ON worksync_documents (collection, json_extract(body, '$.fingerprintUntil'))
  WHERE json_type(body, '$.fingerprintUntil') IS NOT NULL;
