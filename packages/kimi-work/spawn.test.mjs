// plugins#2607: a KIMI_DESKTOP_EXECUTABLE that names a .cmd or .bat on
// Windows cannot be spawned as it is: Node and Bun refuse to spawn one
// without a shell (spawn EINVAL, since the CVE-2024-27980 fix), so the
// override is run through cmd.exe, the way agy-cli and amp-usage run one.
import {test,expect} from 'bun:test';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {_internal as I} from './index.mjs';

const WINDOWS=process.platform==='win32';

test('a .cmd or .bat on Windows runs through cmd.exe, with its path and arguments quoted',()=>{
  for(const extension of ['cmd','bat']) {
    const spec=I.kimiSpawnSpec(`C:\\Program Files\\Kimi\\Kimi.${extension}`,
      ['--user-data-dir=C:\\a b\\profile','x&y'],'win32',{});
    expect(spec.file).toBe('cmd.exe');
    expect(spec.args.slice(0,4)).toEqual(['/d','/v:off','/s','/c']);
    expect(spec.options.windowsVerbatimArguments).toBe(true);
    const command=spec.args.at(-1);
    expect(command).toContain('Program^ Files');
    expect(command).toContain('^&');
  }
});

test('the shell is the one the environment names',()=>{
  expect(I.kimiSpawnSpec('C:\\Kimi.cmd',[],'win32',{ComSpec:'C:\\Windows\\System32\\cmd.exe'}).file)
    .toBe('C:\\Windows\\System32\\cmd.exe');
});

test('an executable is run as it is, without a shell',()=>{
  for(const [file,platform] of [['C:\\Kimi\\Kimi.exe','win32'],['/opt/kimi','linux']]) {
    const args=['--user-data-dir=/tmp/profile'];
    expect(I.kimiSpawnSpec(file,args,platform,{})).toEqual({file,args,options:{}});
  }
});

test('a command path or argument with a line break or NUL is refused',()=>{
  for(const value of ['bad\npath','bad\rpath','bad\0path']) {
    expect(()=>I.kimiSpawnSpec(value+'.cmd',[],'win32',{})).toThrow(/line break or NUL/);
    expect(()=>I.kimiSpawnSpec('C:\\Kimi.cmd',[value],'win32',{})).toThrow(/line break or NUL/);
  }
});

// What the plugin did before the fix: it spawned the .cmd itself, which
// Windows refuses without a shell.
test.skipIf(!WINDOWS)('Windows: a .cmd cannot be spawned as it is, which is what the override used to do',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kimi-work-einval-'));
  try {
    const cmd=path.join(dir,'Kimi.cmd');
    fs.writeFileSync(cmd,'@echo off\r\n');
    let code=null;
    try {
      spawn(cmd,[],{shell:false,stdio:'ignore'});
    } catch(error) {code=error.code;}
    expect(code).toBe('EINVAL');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

// The fix itself, through the plugin's own path: the independent Kimi window
// starts from the .cmd the user named, with its argument as it was written.
test.skipIf(!WINDOWS)('Windows: a KIMI_DESKTOP_EXECUTABLE that is a .cmd starts Kimi, with its argument intact',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kimi-work-cmd-'));
  const profileRoot=path.join(dir,'profiles');
  const override=process.env.KIMI_DESKTOP_EXECUTABLE;
  try {
    const marker=path.join(dir,'ran.txt');
    const cmd=path.join(dir,'Kimi & co.cmd');
    fs.writeFileSync(cmd,`@echo off\r\necho [%*]> "${marker}"\r\n`);
    process.env.KIMI_DESKTOP_EXECUTABLE=cmd;
    const p=I.createPlugin({profileRoot,profileLoginTimeoutMs:2000});
    const method=p.auth.methods.find(m=>m.label==='在独立 Kimi 窗口添加账号');
    expect(method).toBeDefined();
    if(!method)return;
    const flow=await method.authorize(undefined,{signal:new AbortController().signal});
    // It started: no launch failure, and the .cmd really ran.
    expect(flow).toMatchObject({opened:true});
    const deadline=Date.now()+15000;
    while(!fs.existsSync(marker)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));
    expect(fs.existsSync(marker)).toBe(true);
    // The profile folder the plugin made is the argument it passed.
    const ran=fs.readFileSync(marker,'utf8');
    expect(ran).toContain('--user-data-dir=');
    expect(ran).toContain(profileRoot);
  } finally {
    if(override===undefined)delete process.env.KIMI_DESKTOP_EXECUTABLE;
    else process.env.KIMI_DESKTOP_EXECUTABLE=override;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
