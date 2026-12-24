-- BreaSeek 研发模式 V1 · 本地设计样例，仅在空库验证。现有插件不加载本文件。
-- 每个连接启用外键。时间戳为 UTC 毫秒。运行时使用绑定参数。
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

-- owner_key 由宿主配置域和会话 ID 共同确定。一项需求可以覆盖多个仓库。
-- turn_key 取开启任务的用户消息；同一任务内改变目标只增加 epoch，新任务才换 turn_key。
-- input_seq 只在真实用户消息到达时递增，插件发出的 Continue 控制输入不递增。
-- open 可等待用户（needs_user）或权限（permission）；interrupted 只等待用户显式继续，
-- 此时 resume_sid 指向被中断的执行阶段或待复核的报告。关闭、完成、取消均清空等待与续行点。
-- 一个会话最多一个未完成任务，由下方部分唯一索引约束。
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

-- 每次派工生成新 sid。这里只存本会话可读的精简任务和交接内容。
-- running 被中断且任务仍可继续时记 interrupted；用户显式继续会保留原简报并生成新 sid，
-- 旧 sid 立即失效。阶段已报告但复核被中断时保留 reported，由 task.resume_sid 记录待复核点。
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

-- 任务收到的输入。source 由宿主事件或插件发出记录确定，禁止靠正文关键词猜测。
-- 用户消息取 seq = 当前 task.input_seq；Continue 是插件控制输入，seq 为空且不增加 input_seq。
-- epoch 是记录时的代次，landing_epoch 是程序处理后落入的代次；改变目标时后者大于前者。
-- 落点为空表示尚未处理。Continue 要求没有未处理的真实用户输入，且任务处于 interrupted。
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

-- 程序产生的观察记录。一次工具调用可拆成多个事件，去重键包含事件种类和条目序号。
-- 文件类事件保留采集当时的摘要，无法可靠绑定版本时留空。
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

-- 最近一次核对，仅为缓存。复用时程序还要重新检查实际依赖。
CREATE TABLE file_state (
  wid TEXT NOT NULL REFERENCES workspace(wid),
  relpath TEXT NOT NULL,
  digest TEXT,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY(wid, relpath)
) STRICT;

-- 在研登记只用于发现重合工作。到期可接管，旧持有人不能删除新的登记。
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

-- 仅收录已允许分享的结论。阶段结论按工作区隔离，长期经验在同一项目内按版本复核。
-- local_key 为工作区 ID 或空串，避免两个工作树的阶段结论互相覆盖。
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
-- 提交方传入读取时的 baseRev + 1，禁止静默覆盖或跳号。撤回也追加新版本。
CREATE TRIGGER sequential_revision BEFORE INSERT ON knowledge
WHEN NEW.rev <> 1 + COALESCE((
  SELECT MAX(rev) FROM knowledge
  WHERE pid=NEW.pid AND local_key=NEW.local_key AND topic=NEW.topic
),0)
BEGIN
  SELECT RAISE(ABORT,'revision conflict');
END;

-- 撤回仍可执行。发布须以同任务、已验收阶段为依据，不让草稿进入共享候选。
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

-- 验证失败本身可以留在 observation 中。失败的工具调用不自动成为已确认的业务事实。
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

-- 先取最新版本，再判断撤回和可用性。旧版本不会因新版本失效而自动复活。
CREATE VIEW knowledge_head AS
SELECT k.* FROM knowledge k
WHERE k.rev=(SELECT MAX(v.rev) FROM knowledge v
             WHERE v.pid=k.pid AND v.local_key=k.local_key AND v.topic=k.topic);

-- 此视图只判定文件版本是否相符，实际投递由宿主再检查权限、适用条件和阶段。
-- 不在查询结果中暴露来源会话的私有交接、工具原文或提示词。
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
