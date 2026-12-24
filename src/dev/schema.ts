/**
 * Runtime SQLite schema for coding mode V1.
 *
 * Kept byte-for-byte aligned with `docs/06-研发模式V1/coding-mode-v1.sql`
 * (checked by `test/dev-store.test.mjs`): the docs are not packaged, so the
 * plugin carries its own copy. `SCHEMA_VERSION` is the SQLite `user_version`;
 * an existing database at a newer version is refused rather than guessed at.
 */
export const SCHEMA_VERSION = 1

export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
BEGIN;

CREATE TABLE project (
  pid TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('git','dir')),
  identity_key TEXT NOT NULL,
  UNIQUE(kind, identity_key)
) STRICT;

CREATE TABLE workspace (
  wid TEXT PRIMARY KEY,
  pid TEXT NOT NULL REFERENCES project(pid),
  root_key TEXT NOT NULL,
  UNIQUE(pid, root_key),
  UNIQUE(pid, wid)
) STRICT;

CREATE TABLE task (
  tid TEXT PRIMARY KEY,
  owner_key TEXT NOT NULL,
  turn_key TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch >= 1),
  plan_rev INTEGER NOT NULL DEFAULT 0 CHECK (plan_rev >= 0),
  input_seq INTEGER NOT NULL DEFAULT 0 CHECK (input_seq >= 0),
  state TEXT NOT NULL CHECK (state IN ('open','done','cancelled','interrupted')),
  wait_reason TEXT,
  resume_sid TEXT,
  UNIQUE(owner_key, turn_key, epoch),
  CHECK (
    (state = 'open' AND (wait_reason IS NULL OR wait_reason IN ('needs_user','permission'))) OR
    (state = 'interrupted' AND wait_reason = 'interrupted') OR
    (state IN ('done','cancelled') AND wait_reason IS NULL)
  ),
  FOREIGN KEY(tid, resume_sid) REFERENCES stage(tid, sid)
) STRICT;
CREATE UNIQUE INDEX one_unfinished_task ON task(owner_key) WHERE state IN ('open','interrupted');

CREATE TABLE task_scope (
  tid TEXT NOT NULL REFERENCES task(tid),
  wid TEXT NOT NULL REFERENCES workspace(wid),
  PRIMARY KEY(tid, wid)
) STRICT;

CREATE TABLE stage (
  tid TEXT NOT NULL REFERENCES task(tid),
  sid TEXT NOT NULL,
  plan_rev INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('investigate','implement','verify','fix')),
  state TEXT NOT NULL CHECK (state IN ('ready','running','reported','accepted','superseded','cancelled','interrupted')),
  brief_json TEXT NOT NULL CHECK (json_valid(brief_json)),
  report_json TEXT CHECK (report_json IS NULL OR json_valid(report_json)),
  PRIMARY KEY(tid, sid)
) STRICT;
CREATE UNIQUE INDEX one_running_stage ON stage(tid) WHERE state='running';

CREATE TABLE task_input (
  iid TEXT PRIMARY KEY,
  tid TEXT NOT NULL REFERENCES task(tid),
  seq INTEGER CHECK (seq IS NULL OR seq >= 1),
  turn_key TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch >= 1),
  source TEXT NOT NULL CHECK (source IN ('user','plugin')),
  kind TEXT NOT NULL CHECK (kind IN ('goal','interjection','continue')),
  body TEXT NOT NULL CHECK (length(trim(body)) > 0),
  received_at INTEGER NOT NULL,
  landing_epoch INTEGER CHECK (landing_epoch IS NULL OR landing_epoch >= epoch),
  UNIQUE(tid, seq),
  CHECK (
    (source = 'user' AND kind IN ('goal','interjection') AND seq IS NOT NULL) OR
    (source = 'plugin' AND kind = 'continue' AND seq IS NULL)
  )
) STRICT;
CREATE INDEX by_task_input ON task_input(tid, received_at, iid);

CREATE TABLE observation (
  tid TEXT NOT NULL,
  sid TEXT NOT NULL,
  wid TEXT NOT NULL,
  eid TEXT NOT NULL,
  event_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('read','change','test','instruction','other')),
  outcome TEXT NOT NULL CHECK (outcome IN ('ok','failed','skipped','unknown')),
  note TEXT NOT NULL,
  sampled_at INTEGER NOT NULL,
  PRIMARY KEY(tid, wid, eid),
  UNIQUE(tid, sid, event_key),
  FOREIGN KEY(tid, sid) REFERENCES stage(tid, sid),
  FOREIGN KEY(tid, wid) REFERENCES task_scope(tid, wid)
) STRICT;

CREATE TABLE observed_file (
  tid TEXT NOT NULL,
  wid TEXT NOT NULL,
  eid TEXT NOT NULL,
  relpath TEXT NOT NULL,
  digest TEXT NOT NULL CHECK (length(digest)>0),
  PRIMARY KEY(tid, wid, eid, relpath),
  FOREIGN KEY(tid, wid, eid) REFERENCES observation(tid, wid, eid)
) STRICT;
CREATE INDEX by_observed_file ON observed_file(wid,relpath);

CREATE TABLE file_state (
  wid TEXT NOT NULL REFERENCES workspace(wid),
  relpath TEXT NOT NULL,
  digest TEXT,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY(wid, relpath)
) STRICT;

CREATE TABLE research_lease (
  wid TEXT NOT NULL,
  topic TEXT NOT NULL,
  tid TEXT NOT NULL,
  sid TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(wid, topic),
  FOREIGN KEY(tid, sid) REFERENCES stage(tid, sid),
  FOREIGN KEY(tid, wid) REFERENCES task_scope(tid, wid)
) STRICT;

CREATE TABLE knowledge (
  pid TEXT NOT NULL,
  local_key TEXT NOT NULL,
  topic TEXT NOT NULL,
  rev INTEGER NOT NULL CHECK (rev >= 1),
  wid TEXT NOT NULL,
  tid TEXT NOT NULL,
  sid TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('published','withdrawn')),
  body TEXT NOT NULL,
  applicable TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  PRIMARY KEY(pid, local_key, topic, rev),
  UNIQUE(pid, local_key, topic, rev, tid, wid),
  CHECK (local_key='' OR local_key=wid),
  FOREIGN KEY(pid, wid) REFERENCES workspace(pid, wid),
  FOREIGN KEY(tid, wid) REFERENCES task_scope(tid, wid),
  FOREIGN KEY(tid, sid) REFERENCES stage(tid, sid)
) STRICT;
CREATE TRIGGER sequential_revision BEFORE INSERT ON knowledge
WHEN NEW.rev <> 1 + COALESCE((
  SELECT MAX(rev) FROM knowledge
  WHERE pid=NEW.pid AND local_key=NEW.local_key AND topic=NEW.topic
),0)
BEGIN
  SELECT RAISE(ABORT,'revision conflict');
END;

CREATE TRIGGER accepted_publication BEFORE INSERT ON knowledge
WHEN NEW.status='published' AND NOT EXISTS (
  SELECT 1 FROM stage s JOIN task t ON t.tid=s.tid
  WHERE s.tid=NEW.tid AND s.sid=NEW.sid AND s.state='accepted' AND t.state IN ('open','done')
)
BEGIN
  SELECT RAISE(ABORT,'stage not accepted');
END;

CREATE TABLE evidence_ref (
  pid TEXT NOT NULL,
  local_key TEXT NOT NULL,
  topic TEXT NOT NULL,
  rev INTEGER NOT NULL,
  tid TEXT NOT NULL,
  wid TEXT NOT NULL,
  eid TEXT NOT NULL,
  PRIMARY KEY(pid, local_key, topic, rev, eid),
  FOREIGN KEY(pid, local_key, topic, rev, tid, wid)
    REFERENCES knowledge(pid, local_key, topic, rev, tid, wid),
  FOREIGN KEY(tid, wid, eid) REFERENCES observation(tid, wid, eid)
) STRICT;

CREATE TRIGGER accepted_evidence BEFORE INSERT ON evidence_ref
WHEN NOT EXISTS (
  SELECT 1 FROM observation o JOIN stage s ON (s.tid,s.sid)=(o.tid,o.sid)
  WHERE (o.tid,o.wid,o.eid)=(NEW.tid,NEW.wid,NEW.eid)
    AND s.state='accepted' AND o.outcome='ok' AND o.kind IN ('read','test','change')
    AND EXISTS (SELECT 1 FROM observed_file f WHERE (f.tid,f.wid,f.eid)=(o.tid,o.wid,o.eid))
)
BEGIN
  SELECT RAISE(ABORT,'evidence not confirmed');
END;

CREATE VIEW knowledge_head AS
SELECT k.* FROM knowledge k
WHERE k.rev=(SELECT MAX(v.rev) FROM knowledge v
             WHERE v.pid=k.pid AND v.local_key=k.local_key AND v.topic=k.topic);

CREATE VIEW matching_knowledge AS
SELECT w.wid AS target_wid, k.pid, k.local_key, k.topic, k.rev, k.body, k.applicable
FROM knowledge_head k JOIN workspace w ON w.pid=k.pid
WHERE k.status='published' AND (k.local_key='' OR k.local_key=w.wid)
  AND EXISTS (
    SELECT 1 FROM evidence_ref e
    WHERE (e.pid,e.local_key,e.topic,e.rev)=(k.pid,k.local_key,k.topic,k.rev)
  )
  AND NOT EXISTS (
    SELECT 1 FROM evidence_ref e
    LEFT JOIN observed_file f ON (f.tid,f.wid,f.eid)=(e.tid,e.wid,e.eid)
    LEFT JOIN file_state s ON s.wid=w.wid AND s.relpath=f.relpath
    WHERE (e.pid,e.local_key,e.topic,e.rev)=(k.pid,k.local_key,k.topic,k.rev)
      AND (f.digest IS NULL OR s.digest IS NULL OR s.digest<>f.digest)
  );

PRAGMA user_version = 1;
COMMIT;
`
