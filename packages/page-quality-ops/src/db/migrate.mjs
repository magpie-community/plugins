import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import {defaults} from '../domain/settings.mjs';

const baseline=readFileSync(new URL('./001.sql',import.meta.url),'utf8');
const twoShotBudget=readFileSync(new URL('./002.sql',import.meta.url),'utf8');
const groupsSchema=readFileSync(new URL('./003.sql',import.meta.url),'utf8');
const tableNames=db=>db.query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row=>row.name);
const columns=(db,table)=>db.query(`PRAGMA table_info("${table}")`).all().map(row=>`${row.name}:${row.type}:${row.pk}:${row.notnull}`);
function legacyCompatible(db,tables){
  const reference=new Database(':memory:');
  try {
    reference.exec(baseline);
    const expected=tableNames(reference);
    if(JSON.stringify(tables)!==JSON.stringify(expected))return false;
    return expected.every(table=>{
      const wanted=columns(reference,table).filter(value=>table!=='rules'||!value.startsWith('max401:'));
      return JSON.stringify(columns(db,table).sort())===JSON.stringify(wanted.sort());
    });
  } finally {reference.close();}
}

export function migrate(db,path) {
  const version=db.query('PRAGMA user_version').get().user_version;
  if(version===7)return;
  if(![0,1,2,3,4,5,6].includes(version))throw Error('unknown_schema');
  const tables=tableNames(db);
  if(!tables.length)db.exec(baseline);
  else {
    if(version===0 && !legacyCompatible(db,tables))throw Error('unknown_schema');
    if(path!==':memory:')db.query('VACUUM INTO ?').run(`${path}.pre-v${version+1}-${crypto.randomUUID()}.sqlite`);
  }
  db.transaction(()=>{
    if(tables.length && version===0)db.exec('ALTER TABLE rules ADD COLUMN max401 INTEGER NOT NULL DEFAULT 0 CHECK(max401 BETWEEN 0 AND 100)');
    if(version<2)db.exec(twoShotBudget);
    if(version<3)db.exec(groupsSchema);
    const settings={...defaults,...JSON.parse(db.query('SELECT settings_json FROM app_state').get().settings_json)};
    if(version<4){
      db.query('UPDATE monitor_groups SET model=coalesce(model,?),effort=coalesce(effort,?)').run(settings.model,settings.effort);
      db.query(`UPDATE rules SET next_quality=? WHERE selected=1 AND account_key IN
        (SELECT account_key FROM group_members JOIN monitor_groups ON group_id=id WHERE minutes IS NOT NULL)`).run(
          settings.probe || settings.candy ? Date.now()+settings.qualityMinutes*60000 : null);
      db.exec('ALTER TABLE monitor_groups DROP COLUMN minutes');
    }
    if(version<5){
      db.exec('ALTER TABLE monitor_groups ADD COLUMN probe INTEGER NOT NULL DEFAULT 1 CHECK(probe IN (0,1)); ALTER TABLE monitor_groups ADD COLUMN candy INTEGER NOT NULL DEFAULT 1 CHECK(candy IN (0,1))');
      db.query('UPDATE monitor_groups SET probe=?,candy=?').run(Number(settings.probe),Number(settings.candy));
    }
    if(version<6)db.exec('ALTER TABLE pictures ADD COLUMN animation BLOB CHECK (length(animation) BETWEEN 12 AND 3145728)');
    db.exec('ALTER TABLE monitor_groups ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)); PRAGMA user_version=7');
    if(db.query('PRAGMA foreign_key_check').all().length)throw Error('migration_integrity');
  }).immediate();
}
