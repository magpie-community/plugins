import {expect,test} from 'bun:test';
import {localDayBounds,localStamp,setDisplayTimeZone} from '../ui/view.js';
import {appState,saveSettings} from '../src/db/catalog.mjs';
import {openStore} from '../src/db/open.mjs';

test('时区设置只改变显示，时间戳和后台策略不变',()=>{
  const db=openStore(':memory:');
  try {
    const before=appState(db);
    expect(saveSettings(db,before.config_rev,{timeZone:'Asia/Singapore'}).settings.timeZone).toBe('Asia/Singapore');
    expect(appState(db).policy_rev).toBe(before.policy_rev);
    expect(()=>saveSettings(db,appState(db).config_rev,{timeZone:'No/Such_Zone'})).toThrow('invalid_setting:timeZone');
  }finally{db.close();}
});

test('同一时间跨地区换日期，历史日期边界遵守夏令时和非整点时区',()=>{
  try{
    setDisplayTimeZone('Asia/Singapore');
    expect(localStamp(Date.parse('2026-12-04T17:00:00Z'))).toEqual({date:'2026-12-05',time:'01:00:00'});
    setDisplayTimeZone('America/New_York');
    expect(localDayBounds('2026-03-08').map(value=>new Date(value).toISOString())).toEqual(['2026-03-08T05:00:00.000Z','2026-03-09T04:00:00.000Z']);
    expect(localDayBounds('2026-11-01').map(value=>new Date(value).toISOString())).toEqual(['2026-11-01T04:00:00.000Z','2026-11-02T05:00:00.000Z']);
    setDisplayTimeZone('Asia/Kathmandu');
    expect(localDayBounds('2026-12-04').map(value=>new Date(value).toISOString())).toEqual(['2026-12-03T18:15:00.000Z','2026-12-04T18:15:00.000Z']);
  }finally{setDisplayTimeZone();}
});
