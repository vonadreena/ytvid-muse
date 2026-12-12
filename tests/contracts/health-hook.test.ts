import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, readFile, rm, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
test('official hook adapter wakes on failure only, retries after cooldown, clears on health/stop, preserves dry-run state',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'ytvid-hook-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const script=join(dir,'health-hook.sh'),runtime=join(dir,'runtime.sh'),state=join(dir,'state.json'),status=join(dir,'status');
    await copyFile(new URL('../../scripts/muse/health-hook.sh',import.meta.url),script);
    await writeFile(runtime,`hook_state_get() { cat "$TEST_STATE"; }
hook_state_set() { if [[ "$HATCH_HOOK_DRY_RUN" != 1 ]]; then printf '%s' "$1" > "$TEST_STATE"; fi; }
silent() { printf 'silent:%s' "$1"; }
wake() { printf 'wake:%s' "$1"; }
`);
    await writeFile(join(dir,'detect-health.sh'),'cat "$TEST_STATUS"\n');await writeFile(state,'{}');
    const invoke=(dry='0',path=process.env.PATH)=>execFileSync('/bin/bash',[script,'/synthetic','4321','/synthetic/api.sock'],{env:{...process.env,PATH:path,HATCH_HOOK_RUNTIME:runtime,HATCH_HOOK_DRY_RUN:dry,TEST_STATE:state,TEST_STATUS:status},encoding:'utf8'});
    await writeFile(status,'{"status":"unhealthy"}');assert.match(invoke('1'),/^wake:/);assert.equal(await readFile(state,'utf8'),'{}');
    assert.match(invoke(),/^wake:/);assert.match(invoke(),/^silent:ytvid recovery cooldown/);
    await writeFile(state,JSON.stringify({lastWake:Math.floor(Date.now()/1000)-901}));assert.match(invoke(),/^wake:/);
    for(const health of ['healthy','stopped']){await writeFile(status,JSON.stringify({status:health}));assert.match(invoke(),/^silent:/);assert.equal(await readFile(state,'utf8'),'{}');}
    await writeFile(status,'not json');assert.match(invoke(),/^wake:/);
    // A replacement guest may lack Node. Cooldown must still permit a wake.
    const bin=join(dir,'bin');await mkdir(bin);
    for(const [name,target] of [['cat','/bin/cat'],['date','/bin/date'],['dirname','/usr/bin/dirname']])await symlink(target,join(bin,name));
    await writeFile(state,'{}');assert.match(invoke('0',bin),/^wake:/);assert.match(invoke('0',bin),/^silent:ytvid recovery cooldown/);
});
