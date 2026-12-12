import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync,readFileSync,readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore, withWrite } from '../src/db/open.mjs';
import { migrate } from '../src/db/migrate.mjs';

test('事务失败时回滚，外键启用，已有数据库可重新打开', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'quality-ops-db-')), 'test.sqlite');
  const db = openStore(file);
  expect(db.query('PRAGMA foreign_keys').get().foreign_keys).toBe(1);
  expect(() => withWrite(db, () => {
    db.exec('UPDATE app_state SET config_rev=10');
    throw Error('abort');
  })).toThrow('abort');
  expect(db.query('SELECT config_rev FROM app_state').get().config_rev).toBe(1);
  db.close();
  openStore(file).close();
});

test('未知版本和未知旧库拒绝修改', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'quality-ops-old-')), 'test.sqlite');
  const original = new Database(file, {create:true});
  original.exec('CREATE TABLE important (field TEXT); INSERT INTO important VALUES (\'keep\')');
  original.close();
  expect(() => openStore(file)).toThrow('unknown_schema');
  const verify = new Database(file, {readonly:true});
  expect(verify.query('SELECT field FROM important').get().field).toBe('keep');
  verify.close();
});

test('升级识别的旧库，旧规则保持 401 清理关闭，快照可独立回读',()=>{
  const folder=mkdtempSync(join(tmpdir(),'quality-migrate-')),file=join(folder,'quality.sqlite');
  const legacy=new Database(file,{create:true});
  const baseline=readFileSync(new URL('../src/db/001.sql',import.meta.url),'utf8');
  legacy.exec(baseline.replace(/^    max401 INTEGER[^\n]+\n/m,'').replace('PRAGMA user_version = 1','PRAGMA user_version = 0'));
  legacy.exec(`INSERT INTO accounts(account_key,host_instance,provider,host_id,kind,label) VALUES('A','test','codex','a','oauth','A');
    INSERT INTO rules(rule_id,account_key) VALUES('r','A')`);legacy.close();
  const current=openStore(file);
  expect(current.query('SELECT max401 FROM rules').get().max401).toBe(0);current.close();
  const backup=readdirSync(folder).find(name=>name.includes('.pre-v1-'));expect(backup).toBeString();
  const old=new Database(join(folder,backup),{readonly:true});expect(old.query('PRAGMA user_version').get().user_version).toBe(0);
  expect(old.query('SELECT rule_id FROM rules').get().rule_id).toBe('r');old.close();
});

test('迁移取不到写锁时保留旧结构和可读快照',()=>{
  const folder=mkdtempSync(join(tmpdir(),'quality-migration-busy-'));
  const file=join(folder,'quality.sqlite');
  const legacy=new Database(file,{create:true});
  const baseline=readFileSync(new URL('../src/db/001.sql',import.meta.url),'utf8');
  legacy.exec(baseline.replace(/^    max401 INTEGER[^\n]+\n/m,'').replace('PRAGMA user_version = 1','PRAGMA user_version = 0'));
  legacy.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=0; UPDATE app_state SET config_rev=7');
  const writer=new Database(file);
  try {
    writer.exec('BEGIN IMMEDIATE; UPDATE app_state SET config_rev=8');
    expect(()=>migrate(legacy,file)).toThrow(/locked|busy/i);
    expect(legacy.query('PRAGMA user_version').get().user_version).toBe(0);
    expect(legacy.query('PRAGMA table_info(rules)').all().some(column=>column.name==='max401')).toBe(false);
    const name=readdirSync(folder).find(entry=>entry.includes('.pre-v1-'));
    expect(name).toBeString();
    const snapshot=new Database(join(folder,name),{readonly:true});
    try { expect(snapshot.query('SELECT config_rev FROM app_state').get().config_rev).toBe(7); }
    finally {snapshot.close();}
    writer.exec('ROLLBACK');
    migrate(legacy,file);
    expect(legacy.query('PRAGMA user_version').get().user_version).toBe(7);
  } finally {writer.close();legacy.close();}
});

test('v5 截图升级后保留原始字节和分组规则，旧图没有动画',()=>{
  const db=openStore(':memory:');
  try {
    db.exec(`ALTER TABLE pictures DROP COLUMN animation; ALTER TABLE monitor_groups DROP COLUMN enabled; PRAGMA user_version=5;
      INSERT INTO accounts(account_key,host_instance,provider,host_id,kind,label) VALUES('A','lab','codex','a','oauth','A');
      INSERT INTO pictures(picture_id,account_key,captured_at,source,model,effort,width,height,webp)
      VALUES('old','A',1,'manual','demo','high',1,1,X'abcdef');
      INSERT INTO monitor_groups(id,name,probe,candy) VALUES('group','Plus',0,1);`);
    migrate(db,':memory:');
    expect(db.query('SELECT hex(webp) AS bytes,animation FROM pictures').get()).toEqual({bytes:'ABCDEF',animation:null});
    expect(db.query('SELECT probe,candy FROM monitor_groups').get()).toEqual({probe:0,candy:1});
  }finally{db.close();}
});

test('v6 分组升级保持原检测设置，默认启用且开关可持久保存',()=>{
  const db=openStore(':memory:');
  try{
    db.exec(`ALTER TABLE monitor_groups DROP COLUMN enabled; PRAGMA user_version=6;
      INSERT INTO monitor_groups(id,name,probe,candy) VALUES('group','Plus',0,1)`);
    migrate(db,':memory:');
    expect(db.query('SELECT probe,candy,enabled FROM monitor_groups').get()).toEqual({probe:0,candy:1,enabled:1});
    db.exec("UPDATE monitor_groups SET enabled=0 WHERE id='group'");
    migrate(db,':memory:');
    expect(db.query('SELECT enabled FROM monitor_groups').get().enabled).toBe(0);
  }finally{db.close();}
});

test('v3 自定义组周期升级到全局周期，保留成员和模型',()=>{
  const db=new Database(':memory:');
  try {
    for(const file of ['001.sql','002.sql','003.sql'])db.exec(readFileSync(new URL(`../src/db/${file}`,import.meta.url),'utf8'));
    db.exec(`INSERT INTO accounts(account_key,host_instance,provider,host_id,kind,label) VALUES('A','lab','codex','a','oauth','A');
      INSERT INTO rules(rule_id,account_key,next_quality,selected) VALUES('rule','A',100,1);
      INSERT INTO monitor_groups VALUES('group','Plus','group-model','high',2);
      INSERT INTO group_members VALUES('A','group'); UPDATE app_state SET settings_json='{"qualityMinutes":10}'`);
    const before=Date.now();migrate(db,':memory:');
    const row=db.query('SELECT next_quality,model,effort FROM rules JOIN group_members USING(account_key) JOIN monitor_groups ON id=group_id').get();
    expect(row).toMatchObject({model:'group-model',effort:'high'});
    expect(row.next_quality).toBeGreaterThanOrEqual(before+600000);
    expect(row.next_quality).toBeLessThanOrEqual(Date.now()+600000);
  }finally{db.close();}
});

test('v4 原有分组沿用升级前的检测项目，升级后各组可独立修改',()=>{
  const db=new Database(':memory:');
  try{
    for(const file of ['001.sql','002.sql','003.sql'])db.exec(readFileSync(new URL(`../src/db/${file}`,import.meta.url),'utf8'));
    db.exec(`ALTER TABLE monitor_groups DROP COLUMN minutes; PRAGMA user_version=4;
      UPDATE app_state SET settings_json='{"probe":false,"candy":true}';
      INSERT INTO monitor_groups(id,name) VALUES('a','Free'),('b','Plus')`);
    migrate(db,':memory:');
    expect(db.query('SELECT probe,candy FROM monitor_groups ORDER BY id').all()).toEqual([{probe:0,candy:1},{probe:0,candy:1}]);
    db.exec("UPDATE monitor_groups SET probe=1,candy=0 WHERE id='a'");migrate(db,':memory:');
    expect(db.query('SELECT probe,candy FROM monitor_groups ORDER BY id').all()).toEqual([{probe:1,candy:0},{probe:0,candy:1}]);
  }finally{db.close();}
});

test('SQLite 空间不足时整个事务回滚，原库可重新打开',()=>{
  const file=join(mkdtempSync(join(tmpdir(),'quality-page-limit-')),'quality.sqlite');
  const db=openStore(file);
  try {
    const pages=db.query('PRAGMA page_count').get().page_count;
    db.exec(`PRAGMA max_page_count=${pages}`);
    let code;
    try {
      withWrite(db,()=>{
        db.exec('UPDATE app_state SET config_rev=99');
        db.exec("INSERT INTO commands(request_id,fingerprint,created_at) VALUES ('full',hex(zeroblob(1048576)),0)");
      });
    } catch(error){code=error.code;}
    expect(code).toBe('SQLITE_FULL');
  } finally {db.close();}
  const recovered=openStore(file);
  try {
    expect(recovered.query('SELECT config_rev FROM app_state').get().config_rev).toBe(1);
    expect(recovered.query('SELECT * FROM commands').all()).toEqual([]);
    expect(recovered.query('PRAGMA integrity_check').get().integrity_check).toBe('ok');
  } finally {recovered.close();}
});
