/** Existing-installation-only Linux recovery. Never imports bootstrap/install. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, readlink, realpath, symlink, writeFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);
const MARKER = '# ytvid-muse owned recovery v1';
export type RecoveryOptions = { app: string; root: string; privateDir: string; socketGid: number };
export type Plan = RecoveryOptions & { uid: number; gid: number; pgBin: string; node: string; redis: string; apiPort: number; pgPort: number; redisPort: number; aliasRoot: string };
export type Runner = (command: string, args: string[]) => Promise<string>;
const run: Runner = async (command, args) => {
    try { return (await exec(command,args,{timeout:35000,maxBuffer:16384,env:{PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'}})).stdout.trim(); }
    catch { throw Error(`Recovery command failed: ${command.split('/').at(-1)} (private output withheld)`); }
};
async function exists(path: string) { try { await lstat(path);return true; } catch(e) { if ((e as NodeJS.ErrnoException).code==='ENOENT') return false; throw e; } }
function safePath(path: string) { if (!/^\/[A-Za-z0-9_./-]+$/.test(path) || path.split('/').includes('..') || path.includes('//') || path==='/') throw Error('Unsafe installation path');return path; }
function envValues(text: string) {
    const result: Record<string,string>={};
    for(const line of text.split('\n')) { if (!line || line.startsWith('#')) continue; const m=/^([A-Z][A-Z0-9_]*)=([^\r\n]*)$/.exec(line); if(!m)throw Error('Unsupported private environment syntax'); result[m[1]]=m[2]; }
    return result;
}
function port(value: string | undefined, fallback: number) { const n=value===undefined?fallback:Number(value);if(!Number.isInteger(n)||n<1024||n>65535)throw Error('Invalid private port');return n; }
export async function inspectInstallation(options: RecoveryOptions, command: Runner=run): Promise<Plan> {
    const app=safePath(options.app),root=safePath(options.root),privateDir=safePath(options.privateDir);
    if(!root.startsWith(app+'/') || root===app || app.startsWith('/run/') || privateDir===app || privateDir.startsWith(root+'/'))throw Error('Invalid installation boundaries');
    for(const p of [app,root,privateDir]) if(await realpath(p)!==p)throw Error('Installation paths must be canonical');
    if(await exists(join(root,'bootstrap/STOPPED'))) throw Error('Installation intentionally stopped');
    const privateFiles=['bootstrap/runtime.env','bootstrap/secrets.env'];
    for(const file of privateFiles) {
        const s=await lstat(join(root,file));
        if(!s.isFile() || (s.mode & 0o077)!==0)throw Error('Private configuration must be a regular owner-only file');
    }
    const runtime=envValues(await readFile(join(root,privateFiles[0]),'utf8'));
    const secrets=envValues(await readFile(join(root,privateFiles[1]),'utf8'));
    for(const key of ['MUSE_BRIDGE_SECRET','TOKENS_MASTER_KEY']) if(!secrets[key] || secrets[key].length<32 || runtime[key]!==secrets[key])throw Error('Existing keys missing or inconsistent');
    if(!secrets.QUEUE_PREFIX)throw Error('Existing queue identity missing');
    const pgData=join(root,'data/postgres');const owner=await lstat(pgData);
    if(!owner.isDirectory() || owner.uid===0 || owner.gid===0)throw Error('Existing database requires a dedicated non-root owner');
    const version=(await readFile(join(pgData,'PG_VERSION'),'utf8')).trim();
    if(!/^\d{2}$/.test(version))throw Error('Invalid existing database version');
    for(const file of ['global/pg_control','base']) if(!await exists(join(pgData,file)))throw Error('Existing PostgreSQL cluster incomplete');
    for(const p of ['data/redis','data/run','downloads','logs']) {const s=await lstat(join(root,p));if(!s.isDirectory()||s.uid!==owner.uid)throw Error('Runtime directory owner mismatch');}
    for(const p of ['apps/api/src/main.ts','apps/worker/src/main.ts','scripts/muse/detect-health.sh','node_modules']) await access(join(app,p));
    const apiPort=port(runtime.YTVID_MUSE_API_PORT,4321),pgPort=port(runtime.YTVID_MUSE_PG_PORT,55432),redisPort=port(runtime.YTVID_MUSE_REDIS_PORT,56379);
    if(new Set([apiPort,pgPort,redisPort]).size!==3)throw Error('Private ports collide');
    let db: URL,redisUrl: URL;try{db=new URL(runtime.YTVID_MUSE_DATABASE_URL);redisUrl=new URL(runtime.YTVID_MUSE_REDIS_URL);}catch{throw Error('Invalid existing database/queue configuration');}
    if(db.hostname!=='127.0.0.1'||Number(db.port)!==pgPort||db.pathname!=='/ytvid_muse'||redisUrl.hostname!=='127.0.0.1'||Number(redisUrl.port)!==redisPort)throw Error('Existing local database/queue configuration mismatch');
    if(runtime.YTVID_MUSE_API_SOCKET!==join(privateDir,'api.sock'))throw Error('Existing Space socket configuration mismatch');
    if(!Number.isInteger(options.socketGid)||options.socketGid<1)throw Error('Invalid executor socket group');
    const pgBin=`/usr/lib/postgresql/${version}/bin`;
    for(const p of [`${pgBin}/postgres`,`${pgBin}/pg_isready`,'/usr/bin/redis-server','/usr/bin/redis-cli','/usr/bin/curl','/usr/bin/timeout'])await access(p,constants.X_OK);
    const node=safePath(await command('which',['node']));
    const major=Number((await command(node,['--version'])).replace(/^v/,'').split('.')[0]);if(major<22)throw Error('Node 22+ required');
    return {...options,uid:owner.uid,gid:owner.gid,pgBin,node,redis:'/usr/bin/redis-server',apiPort,pgPort,redisPort,aliasRoot:'/run/ytvid-muse/app'+root.slice(app.length)};
}
export function serviceUnits(p: Plan): Record<string,string> {
    const aliasApp='/run/ytvid-muse/app',aliasPrivate='/run/ytvid-muse/space-private';
    const common=(component:string,after:string[],extra:string,start:string,ready='',requires:string[]=after)=>`${MARKER}
[Unit]
Description=ytvid-muse ${component}
After=${['network.target',...after].join(' ')}
${requires.length?'Requires='+requires.join(' ')+'\n':''}ConditionPathExists=!${p.root}/bootstrap/STOPPED
StartLimitIntervalSec=0
[Service]
Type=simple
User=ytvidmuse
Group=${p.gid}
SupplementaryGroups=${p.socketGid}
BindPaths=${p.app}:${aliasApp} ${p.privateDir}:${aliasPrivate}
WorkingDirectory=${aliasApp}
EnvironmentFile=${p.root}/bootstrap/runtime.env
Environment=PATH=/usr/local/bin:/usr/bin:/bin
${extra}ExecStart=/usr/bin/env YTVID_MUSE_HOME=${p.aliasRoot} YTVID_MUSE_DOWNLOAD_ROOT=${p.aliasRoot}/downloads YTVID_MUSE_DEV_GOOGLE_DIR=${p.aliasRoot}/dev-google YTVID_MUSE_API_SOCKET=${aliasPrivate}/api.sock YTVID_MUSE_SOCKET_GID=${p.socketGid} YTVID_MUSE_SOCKET_MODE=666 ${start}
${ready?`ExecStartPost=/usr/bin/timeout 30 /bin/sh -c 'until ${ready}; do sleep 0.25; done'\n`:''}Restart=on-failure
RestartSec=3
TimeoutStartSec=35
TimeoutStopSec=30
KillMode=control-group
UMask=0077
StandardOutput=append:${p.root}/logs/${component}-service.log
StandardError=append:${p.root}/logs/${component}-service.log
[Install]
WantedBy=default.target
`;
    return {
        'ytvid-muse-postgres.service':common('postgres',[],'',`${p.pgBin}/postgres -D ${p.aliasRoot}/data/postgres -p ${p.pgPort} -k ${p.aliasRoot}/data/run -h 127.0.0.1`,`${p.pgBin}/pg_isready -q -h 127.0.0.1 -p ${p.pgPort}`),
        'ytvid-muse-redis.service':common('redis',['ytvid-muse-postgres.service'],'',`${p.redis} --bind 127.0.0.1 --port ${p.redisPort} --dir ${p.aliasRoot}/data/redis --daemonize no --save "" --appendonly yes`, `/usr/bin/redis-cli -h 127.0.0.1 -p ${p.redisPort} ping | /usr/bin/grep -qx PONG`),
        'ytvid-muse-api.service':common('api',['ytvid-muse-postgres.service','ytvid-muse-redis.service'],'',`${p.node} ${aliasApp}/apps/api/src/main.ts`, `/usr/bin/curl -fsS --max-time 2 http://127.0.0.1:${p.apiPort}/health >/dev/null`),
        'ytvid-muse-worker.service':common('worker',['ytvid-muse-api.service','ytvid-muse-postgres.service','ytvid-muse-redis.service'],'',`${p.node} ${aliasApp}/apps/worker/src/main.ts`,'',['ytvid-muse-postgres.service','ytvid-muse-redis.service']),
    };
}
async function ensureUser(p:Plan,command:Runner) {
    const passwd=(await readFile('/etc/passwd','utf8')).trim().split('\n').map(s=>s.split(':'));
    const named=passwd.find(s=>s[0]==='ytvidmuse');const byId=passwd.find(s=>Number(s[2])===p.uid);
    if(named){if(Number(named[2])!==p.uid||Number(named[3])!==p.gid||byId!==named)throw Error('Dedicated user identity collision');}
    else {
        if(byId)throw Error('Existing PostgreSQL UID belongs to another user');
        const groups=(await readFile('/etc/group','utf8')).trim().split('\n').map(s=>s.split(':'));
        if(!groups.some(s=>Number(s[2])===p.gid)) {
            if(groups.some(s=>s[0]==='ytvidmuse'))throw Error('Dedicated group name collision');
            await command('groupadd',['--gid',String(p.gid),'ytvidmuse']);
        }
        await command('useradd',['--uid',String(p.uid),'--gid',String(p.gid),'--no-create-home','--home-dir','/nonexistent','--shell','/usr/sbin/nologin','ytvidmuse']);
    }
    await command('getent',['group',String(p.socketGid)]);
}
export async function recover(p:Plan,command:Runner=run, facilities: {
    systemDir?: string; runDir?: string; readProc?: (path:string)=>Promise<string>; verifyUser?: (p:Plan,command:Runner)=>Promise<void>;
} = {}) {
    const systemDir=facilities.systemDir ?? '/etc/systemd/system';
    const runDir=facilities.runDir ?? '/run/ytvid-muse';
    const readProc=facilities.readProc ?? ((path:string)=>readFile(path,'utf8'));
    if(await exists(join(p.root,'bootstrap/STOPPED')))return {status:'stopped'};
    const units=serviceUnits(p);const canonical=join(p.root,'bootstrap/linux-units');
    // Refuse unfamiliar registrations before writing any unit or starting a process.
    for(const name of Object.keys(units)) {
        const target=join(systemDir,name);
        if(await exists(target)) {
            const s=await lstat(target);
            if(!s.isSymbolicLink()||await readlink(target)!==join(canonical,name))throw Error('Foreign service registration; recovery blocked');
            if(!(await readFile(target,'utf8')).startsWith(MARKER+'\n'))throw Error('Foreign canonical service; recovery blocked');
        }
    }
    // Compare listening process ownership to systemd MainPID. Never kill/adopt by PID.
    for(const [component,port] of [['postgres',p.pgPort],['redis',p.redisPort],['api',p.apiPort]] as const) {
        const listeners=await command('ss',['-H','-ltnp',`sport = :${port}`]);
        if(!listeners)continue;
        const pid=await command('systemctl',['show',`ytvid-muse-${component}.service`,'--property=MainPID','--value']);
        const pids=[...listeners.matchAll(/pid=(\d+)/g)].map(m=>m[1]);
        if(pid==='0'||pids.some(v=>v!==pid))throw Error('Unexpected private port owner; recovery blocked');
        if(!pids.length) {
            // The guest exec namespace can hide listener PIDs from ss, and
            // root there cannot readlink the service's /proc/<pid>/fd. Bind
            // the port to the unit directly instead: every LISTEN socket on
            // the port in /proc/net/tcp{,6} must be loopback, owned by the
            // dedicated installation UID, and its inode must appear as
            // socket:[inode] in the unit MainPID's fd table, read as the
            // service UID itself via runuser (owner read, no ptrace attach,
            // no scope/capability change). Unreadable fd data fails closed.
            // The strict health probe below additionally gates API identity
            // before success is reported.
            const cmdline=await readProc(`/proc/${pid}/cmdline`).catch(()=>'');
            const expected={postgres:'postgres',redis:'redis-server',api:'apps/api/src/main.ts'}[component];
            if(!cmdline.includes(expected))throw Error('Unexpected private port owner; recovery blocked');
            const listenInodes=new Set<string>();
            for(const table of ['/proc/net/tcp','/proc/net/tcp6']) {
                const text=await readProc(table).catch(()=>'');
                for(const line of text.split('\n').slice(1)) {
                    const f=line.trim().split(/\s+/);
                    if(f.length<10||f[3]!=='0A')continue;
                    const [addr,hexPort]=f[1].split(':');
                    if(parseInt(hexPort,16)!==port)continue;
                    const loopback=addr==='0100007F'||addr==='00000000000000000000000001000000';
                    if(!loopback||Number(f[7])!==p.uid)throw Error('Unexpected private port owner; recovery blocked');
                    listenInodes.add(f[9]);
                }
            }
            if(!listenInodes.size)throw Error('Unexpected private port owner; recovery blocked');
            const fdScript='const fs=require("fs");const pid=process.argv[1];const out=[];for(const fd of fs.readdirSync("/proc/"+pid+"/fd")){try{const m=/^socket:\\[(\\d+)\\]$/.exec(fs.readlinkSync("/proc/"+pid+"/fd/"+fd));if(m)out.push(m[1]);}catch{}}console.log(out.join(","));';
            const fdInodes=new Set((await command('runuser',['-u','ytvidmuse','--',p.node,'-e',fdScript,pid])).split(',').filter(Boolean));
            if(!fdInodes.size||[...listenInodes].some(inode=>!fdInodes.has(inode)))throw Error('Unexpected private port owner; recovery blocked');
        }
    }
    await (facilities.verifyUser ?? ensureUser)(p,command);
    for(const path of [runDir,join(runDir,'app'),join(runDir,'space-private'),canonical])await mkdir(path,{recursive:true,mode:0o755});
    for(const [name,body] of Object.entries(units)) {
        const source=join(canonical,name);if(await exists(source)&&!(await readFile(source,'utf8')).startsWith(MARKER+'\n'))throw Error('Foreign canonical unit');
        await writeFile(source,body,{mode:0o644});
        const target=join(systemDir,name);if(!await exists(target))await symlink(source,target);
    }
    await command('systemctl',['daemon-reload']);
    await command('systemctl',['enable',...Object.keys(units)]);
    for(const name of Object.keys(units)) {
        if(await exists(join(p.root,'bootstrap/STOPPED')))return {status:'stopped'};
        await command('systemctl',['reset-failed',name]);await command('systemctl',['start',name]);
        if(await command('systemctl',['is-active',name])!=='active')throw Error('Owned service not active');
    }
    // Root probes alone do not establish Space executor access. The caller must
    // verify signed getOverview in the existing Space after this returns.
    let healthy=false;
    for(let i=0;i<10;i++) {
        if(await exists(join(p.root,'bootstrap/STOPPED')))return {status:'stopped'};
        try { await command('/bin/bash',[join(p.app,'scripts/muse/detect-health.sh'),p.root,String(p.apiPort),join(p.privateDir,'api.sock')]);healthy=true;break; }
        catch { if(i<9)await new Promise(r=>setTimeout(r,1000)); }
    }
    if(!healthy)throw Error('Full runtime/bridge readiness failed');
    return {status:'healthy',spaceVerification:'required'};
}
async function main() {
    const [mode,app,root,privateDir,gid]=process.argv.slice(2);
    if(!['inspect','recover','locked-recover'].includes(mode)||!app||!root||!privateDir||!gid)throw Error('Usage: linux-recover.ts inspect|recover APP ROOT SPACE_PRIVATE SOCKET_GID');
    if(process.platform!=='linux'||process.getuid?.()!==0)throw Error('Linux guest root required');
    if(await exists(join(safePath(root),'bootstrap/STOPPED'))){process.stdout.write('{"status":"stopped"}\n');return;}
    if(mode==='recover') {
        // Kernel flock releases on exit/crash. Timeout bounds the entire attempt;
        // command outputs remain private. Concurrent calls fail with exit 75.
        await exec('/usr/bin/flock',['-n','-E','75',join(root,'bootstrap/recovery.lock'),'/usr/bin/timeout','150',process.execPath,fileURLToPath(import.meta.url),'locked-recover',app,root,privateDir,gid],{timeout:155000,maxBuffer:16384}).catch(()=>{throw Error('Recovery blocked, already running, or timed out (private output withheld)');});
        process.stdout.write('{"status":"completed","spaceVerification":"required"}\n');return;
    }
    const plan=await inspectInstallation({app,root,privateDir,socketGid:Number(gid)});
    const result=mode==='inspect'?{status:'validated',units:Object.keys(serviceUnits(plan))}:await recover(plan);
    process.stdout.write(JSON.stringify(result)+'\n');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(e=>{process.stderr.write((e instanceof Error?e.message:'Recovery blocked')+'\n');process.exitCode=1;});
