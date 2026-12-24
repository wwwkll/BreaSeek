// 仅验证设计中的数据约束，使用合成记录和内存数据库。无需启动 DSH、Git 或模型。
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const db = new DatabaseSync(':memory:')
db.exec(readFileSync(new URL('./coding-mode-v1.sql', import.meta.url), 'utf8'))
const run = (sql, ...args) => db.prepare(sql).run(...args)
const insert = (table, ...args) => run('INSERT INTO ' + table + ' VALUES (' + args.map(() => '?').join(',') + ')', ...args)
const visible = (wid, topic) => db.prepare(
  'SELECT rev FROM matching_knowledge WHERE target_wid=? AND topic=?'
).get(wid, topic)?.rev
let checks = 0
function check(name, fn) {
  fn()
  console.log('OK', ++checks, name)
}

try {
  insert('project', 'repo', 'git', 'mock/repo/.git')
  insert('project', 'copy', 'dir', 'mock/copy')
  for (const w of ['main','tree','isolated']) {
    insert('workspace', w, w === 'isolated' ? 'copy' : 'repo', 'mock/' + w)
    for (const path of ['mobile.vue','acl.ts']) insert('file_state', w, path, 'H1', 1)
  }
  for (const t of ['a','b']) {
    insert('task', t, 'owner-'+t, 'turn1', 1, 1, 0, 'open', null, null)
    insert('task_scope', t, 'main')
    insert('stage', t, 's1', 1, 'investigate', 'running', '{}', null)
    insert('observation', t, 's1', 'main', 'e1', 'read-1', 'read', 'ok', 'private-'+t, 1)
    for (const path of ['mobile.vue','acl.ts']) insert('observed_file', t, 'main', 'e1', path, 'H1')
  }
  function publish(t, scope, topic, rev, status='published', evidence='e1') {
    db.exec('BEGIN IMMEDIATE')
    try {
      insert('knowledge','repo',scope,topic,rev,'main',t,'s1',status,'sanitized','API only',2)
      if (status==='published') insert('evidence_ref','repo',scope,topic,rev,t,'main',evidence)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  check('一项任务可以涉及多个仓库，不能引用未绑定的工作区', () => {
    insert('task_scope','a','isolated')
    assert.throws(() => insert('observation','b','s1','isolated','x','read-2','read','ok','',2), /FOREIGN KEY/i)
  })
  check('同一阶段的重复事件不会生成第二条记录', () => {
    assert.throws(() => insert('observation','a','s1','main','e2','read-1','read','ok','',1), /UNIQUE/i)
  })
  check('同一任务不会同时派发两个执行阶段', () => {
    assert.throws(() => insert('stage','a','s2',1,'fix','running','{}',null), /UNIQUE/i)
  })
  check('调查登记过期接管后旧令牌无法释放新登记', () => {
    insert('research_lease','main','channel','a','s1','token-a',10)
    const acquire = now => run("UPDATE research_lease SET tid='b',token='token-b',expires_at=30 WHERE wid='main' AND topic='channel' AND expires_at<=?", now).changes
    assert.equal(acquire(9),0)
    assert.equal(acquire(11),1)
    assert.equal(run("DELETE FROM research_lease WHERE wid='main' AND topic='channel' AND token='token-a'").changes,0)
  })
  check('进行中的阶段即使有文件版本也不能发布', () => {
    assert.throws(() => publish('a','main','draft',1), /stage not accepted/)
    assert.equal(visible('main','draft'),undefined)
  })
  check('阶段成果在原工作区可见，视图不输出私有记录', () => {
    run("UPDATE stage SET state='accepted' WHERE tid='a'")
    publish('a','main','acl',1)
    assert.equal(visible('main','acl'),1)
    assert.equal(visible('tree','acl'),undefined)
    const row=db.prepare('SELECT * FROM matching_knowledge').get()
    assert.deepEqual(Object.keys(row).sort(), ['applicable','body','local_key','pid','rev','target_wid','topic'])
  })
  check('同项目同版本可复用长期经验，独立副本隔离', () => {
    publish('a','','channel',1)
    assert.equal(visible('tree','channel'),1)
    assert.equal(visible('isolated','channel'),undefined)
  })
  check('交错提交时基于同一旧版本的第二次更新被拒', () => {
    run("UPDATE stage SET state='accepted' WHERE tid='b'")
    publish('a','','channel',2)
    assert.throws(() => publish('b','','channel',2), /revision conflict/)
    assert.equal(visible('main','channel'),2)
  })
  check('无效证据导致本次发布整体回滚', () => {
    assert.throws(() => publish('a','','channel',3,'published','unknown'), /evidence not confirmed/)
    assert.equal(visible('main','channel'),2)
  })
  check('失败、未绑定版本和未验收的其他阶段均不能为已验收结论背书', () => {
    insert('stage','b','s2',2,'verify','running','{}',null)
    for(const [eid,sid,outcome,file] of [['e2','s1','failed',true],['e3','s1','ok',false],['e4','s2','ok',true]]){
      insert('observation','b',sid,'main',eid,eid,'test',outcome,'test note',2)
      if(file) insert('observed_file','b','main',eid,'acl.ts','H1')
      assert.throws(()=>publish('b','','channel',3,'published',eid),/evidence not confirmed/)
      assert.equal(visible('main','channel'),2)
    }
  })
  check('单个依赖变更只影响对应工作区，迟到发布不冒充新版', () => {
    run("UPDATE file_state SET digest='H2',checked_at=2 WHERE wid='main' AND relpath='acl.ts'")
    publish('b','main','late',1)
    assert.equal(visible('main','late'),undefined)
    assert.equal(visible('main','channel'),undefined)
    assert.equal(visible('tree','channel'),2)
  })
  check('缺失依赖时无法作为当前结论复用', () => {
    run("DELETE FROM file_state WHERE wid='tree' AND relpath='mobile.vue'")
    assert.equal(visible('tree','channel'),undefined)
    insert('file_state','tree','mobile.vue','H1',3)
    assert.equal(visible('tree','channel'),2)
  })
  check('撤回最新版本后旧结论不会自动复活', () => {
    publish('a','','channel',3,'withdrawn')
    assert.equal(visible('tree','channel'),undefined)
  })
  check('每个会话最多一个未完成任务，等待原因与状态一致', () => {
    insert('task','c','owner-c','turn-c',1,0,0,'open',null,null)
    assert.throws(()=>insert('task','c2','owner-c','turn-c2',1,0,0,'open',null,null),/UNIQUE/i)
    assert.throws(()=>run("UPDATE task SET state='interrupted',wait_reason='needs_user' WHERE tid='c'"),/CHECK/i)
    run("UPDATE task SET state='interrupted',wait_reason='interrupted' WHERE tid='c'")
    assert.throws(()=>run("UPDATE task SET wait_reason='needs_user' WHERE tid='c'"),/CHECK/i)
    run("UPDATE task SET state='open',wait_reason='needs_user' WHERE tid='c'")
    run("UPDATE task SET state='cancelled',wait_reason=NULL WHERE tid='c'")
  })
  check('Continue 保留原任务，用户输入与插件控制输入分开记账', () => {
    insert('task','d','owner-d','turn-d',1,0,0,'open',null,null)
    insert('task_input','i1','d',1,'turn-d',1,'user','goal','修复渠道',100,1)
    run("UPDATE task SET input_seq=1 WHERE tid='d'")
    assert.throws(()=>insert('task_input','ix','d',1,'turn-d',1,'user','interjection','重复序号',101,null),/UNIQUE/i)
    assert.throws(()=>insert('task_input','iy','d',null,'turn-d',1,'user','goal','缺少序号',102,null),/CHECK/i)
    assert.throws(()=>insert('task_input','iz','d',2,'turn-d',1,'plugin','continue','   ',103,null),/CHECK/i)
    assert.throws(()=>insert('task_input','iw','d',2,'turn-d',1,'plugin','continue','继续',103,null),/CHECK/i)
    assert.throws(()=>run("UPDATE task_input SET landing_epoch=0 WHERE iid='i1'"),/CHECK/i)
    insert('stage','d','s-old',1,'implement','interrupted','{"kind":"implement"}',null)
    run("UPDATE task SET state='interrupted',wait_reason='interrupted',resume_sid='s-old' WHERE tid='d'")
    insert('task_input','i2','d',null,'turn-d',1,'plugin','continue','用户点击继续',104,null)
    insert('stage','d','s-new',1,'implement','running','{"kind":"implement"}',null)
    run("UPDATE task SET state='open',wait_reason=NULL,resume_sid=NULL WHERE tid='d'")
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stage WHERE tid='d' AND state='interrupted'").get().n,1)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stage WHERE tid='d' AND state='running'").get().n,1)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM task_input WHERE tid='d' AND source='user'").get().n,1)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM task_input WHERE tid='d' AND source='plugin' AND seq IS NULL").get().n,1)
  })
  check('外键和结构完整', () => {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  })
} finally {
  db.close()
}
