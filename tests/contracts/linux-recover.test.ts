import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, readlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serviceUnits, recover, inspectInstallation, type Plan } from '../../scripts/muse/linux-recover.ts';
const plan:Plan={app:'/srv/muse-app',root:'/srv/muse-app/.runtime-home',privateDir:'/srv/muse-space/private',socketGid:65534,uid:1000,gid:1000,pgBin:'/usr/lib/postgresql/16/bin',node:'/usr/bin/node',redis:'/usr/bin/redis-server',apiPort:4321,pgPort:55432,redisPort:56379,aliasRoot:'/run/ytvid-muse/app/.runtime-home'};
test('units are foreground, scoped, ordered, bounded and load original env with effective alias overrides',()=>{
    const units=serviceUnits(plan);assert.equal(Object.keys(units).length,4);
    for(const body of Object.values(units)) {
        assert.match(body,/User=ytvidmuse\nGroup=1000/);assert.match(body,/BindPaths=.*muse-app:\/run\/ytvid-muse\/app/);
        assert.match(body,/EnvironmentFile=.*bootstrap\/runtime.env/);assert.match(body,/ExecStart=\/usr\/bin\/env YTVID_MUSE_HOME=\/run\/ytvid-muse\/app\/\.runtime-home/);
        assert.match(body,/Restart=on-failure/);assert.match(body,/WantedBy=default.target/);assert.match(body,/ConditionPathExists=!.*\/STOPPED/);
        assert.doesNotMatch(body,/initdb|pg_ctl|migrat|bootstrapServices|daemonize yes|kill /);
    }
    assert.match(units['ytvid-muse-api.service'],/Requires=ytvid-muse-postgres.service ytvid-muse-redis.service/);
    assert.match(units['ytvid-muse-worker.service'],/After=.*ytvid-muse-api.service/);
    assert.match(units['ytvid-muse-worker.service'],/Requires=ytvid-muse-postgres.service ytvid-muse-redis.service/);
    assert.doesNotMatch(units['ytvid-muse-worker.service'],/Requires=[^\n]*ytvid-muse-api\.service/);
    assert.match(units['ytvid-muse-postgres.service'],/ExecStartPost=.*timeout 30.*pg_isready/);
    assert.match(units['ytvid-muse-redis.service'],/--appendonly yes/);
});
async function fixture(t: { after(fn:()=>Promise<void>):void }) {
    const dir=await realpath(await mkdtemp(join(tmpdir(),'ytvid-recovery-')));t.after(()=>rm(dir,{recursive:true,force:true}));
    const root=join(dir,'app/state');await mkdir(join(root,'bootstrap'),{recursive:true});
    const systemDir=join(dir,'units');await mkdir(systemDir);await mkdir(join(dir,'private'));
    return {p:{...plan,app:join(dir,'app'),root,privateDir:join(dir,'private')},facilities:{systemDir,runDir:join(dir,'run'),verifyUser:async()=>{}},dir};
}
test('repeat recovery preserves private bytes, unit identity and healthy components while validating all health',async t=>{
    const {p,facilities}=await fixture(t);
    const secret='SYNTHETIC-PRIVATE-CONTENT\n';await writeFile(join(p.root,'bootstrap/runtime.env'),secret);await writeFile(join(p.root,'bootstrap/secrets.env'),secret);
    const calls:Array<[string,string[]]>=[];
    const command=async(cmd:string,args:string[])=>{calls.push([cmd,args]);return cmd==='systemctl'&&args[0]==='is-active'?'active':'';};
    for(let i=0;i<2;i++)assert.equal((await recover(p,command,facilities)).status,'healthy');
    assert.equal(await readFile(join(p.root,'bootstrap/runtime.env'),'utf8'),secret);assert.equal(await readFile(join(p.root,'bootstrap/secrets.env'),'utf8'),secret);
    assert.equal(await readlink(join(facilities.systemDir,'ytvid-muse-api.service')),join(p.root,'bootstrap/linux-units/ytvid-muse-api.service'));
    assert.deepEqual(calls.filter(([c,a])=>c==='systemctl'&&a[0]==='start').slice(0,4).map(([,a])=>a[1]),Object.keys(serviceUnits(p)));
    assert.equal(calls.filter(([c])=>c==='/bin/bash').length,2);
    assert.equal(calls.some(([,a])=>a.includes('restart')||a.includes('stop')),false);
});
test('intentional stop causes no command, and foreign listener/registration blocks before services start',async t=>{
    const {p,facilities}=await fixture(t);let calls=0;
    await writeFile(join(p.root,'bootstrap/STOPPED'),'');
    assert.equal((await recover(p,async()=>{calls++;return '';},facilities)).status,'stopped');assert.equal(calls,0);
    await rm(join(p.root,'bootstrap/STOPPED'));
    await assert.rejects(recover(p,async(c)=>c==='ss'?'LISTEN pid=1234':'0',facilities),/Unexpected private port owner/);
    await writeFile(join(facilities.systemDir,'ytvid-muse-api.service'),'foreign');
    await assert.rejects(recover(p,async()=>{throw Error('must not execute');},facilities),/Foreign service registration/);
});
test('missing private state and unsafe paths refuse recovery without initializing state',async t=>{
    const {p}=await fixture(t);
    await assert.rejects(inspectInstallation({...p,app:'/tmp/x%spec'}),/Unsafe installation path/);
    await assert.rejects(inspectInstallation(p),/ENOENT/);
});

test('hidden listener PIDs require exact unit fd inode binding and reject foreign uid/inode/unreadable fd',async t=>{
    const {p,facilities}=await fixture(t);
    const ids:Record<string,string>={postgres:'101',redis:'102',api:'103'};
    const commands:Record<string,string>={'101':'postgres','102':'redis-server','103':'apps/api/src/main.ts'};
    let foreignUid=false, foreignInode=false, unreadable=false;
    const io={...facilities,readProc:async(path:string)=>{
        if(path.endsWith('/cmdline'))return commands[path.split('/')[2]] ?? '';
        if(path.endsWith('tcp6'))return 'header\n';
        return 'header\n'+[p.pgPort,p.redisPort,p.apiPort].map((port,i)=>'0: 0100007F:'+port.toString(16).toUpperCase()+' 00000000:0000 0A 0 0 0 '+(foreignUid?2000:p.uid)+' 0 '+(101+i)+'0').join('\n');
    }};
    const command=async(cmd:string,args:string[])=>{
        if(cmd==='ss')return 'LISTEN (PID hidden)';
        if(cmd==='systemctl'&&args[0]==='show')return ids[args[1].split('-').at(-1)!.split('.')[0]];
        if(cmd==='systemctl'&&args[0]==='is-active')return 'active';
        if(cmd==='runuser'){if(unreadable)throw Error('fd inaccessible');return foreignInode?'99999':args.at(-1)+'0';}
        return '';
    };
    assert.equal((await recover(p,command,io)).status,'healthy');
    foreignUid=true;await assert.rejects(recover(p,command,io),/Unexpected private port owner/);foreignUid=false;
    foreignInode=true;await assert.rejects(recover(p,command,io),/Unexpected private port owner/);foreignInode=false;
    unreadable=true;await assert.rejects(recover(p,command,io),/fd inaccessible/);
});
