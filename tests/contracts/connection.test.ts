import assert from 'node:assert/strict';
import test from 'node:test';
import { createConnectionMonitor, type ConnectionClock, type ConnectionState } from '../../apps/muse-space/ui/connection.ts';
import { createInitialState } from '../../apps/muse-space/ui/actions.ts';
import { renderMuseUi } from '../../apps/muse-space/ui/render.ts';
class Clock implements ConnectionClock {
    time = 1000;
    id = 0;
    jobs = new Map<number, { at: number; fn: () => void }>();
    now = () => this.time;
    setTimeout = (fn: () => void, delay: number) => { const id = ++this.id; this.jobs.set(id, { at: this.time + delay, fn }); return id; };
    clearTimeout = (id: unknown) => { this.jobs.delete(id as number); };
    async advance(ms: number) {
        const end = this.time + ms;
        for (;;) {
            const next = [...this.jobs].sort((a,b) => a[1].at-b[1].at)[0];
            if (!next || next[1].at > end) break;
            this.time = next[1].at; this.jobs.delete(next[0]); next[1].fn(); await flush();
        }
        this.time = end; await flush();
    }
}
async function flush() { for (let i=0;i<8;i++) await Promise.resolve(); }
test('read retries back off to 30 seconds, recover automatically, retain verified data and reset backoff', async () => {
    const clock = new Clock(); const calls: number[] = []; const states: Readonly<ConnectionState<{ ready: boolean; value: number }>>[] = [];
    let ready = false;
    const monitor = createConnectionMonitor({ clock, load: async () => { calls.push(clock.now()); return { ready, value: calls.length }; }, isReady: d => d.ready, onState: s => states.push(s) });
    monitor.start(); monitor.start(); await flush();
    for (const delay of [5000,10000,20000,30000]) await clock.advance(delay);
    assert.deepEqual(calls, [1000,6000,16000,36000,66000]);
    ready=true; await clock.advance(30000);
    assert.equal(monitor.getState().phase,'ready'); const saved = monitor.getState().data;
    ready=false; await clock.advance(30000);
    assert.equal(monitor.getState().phase,'recovering'); assert.equal(monitor.getState().data,saved);
    assert.equal(monitor.getState().lastVerifiedAt,96000);
    await clock.advance(5000); assert.equal(calls.at(-1),131000);
    monitor.stop(); assert.equal(clock.jobs.size,0); const count=states.length;
    await clock.advance(100000); monitor.refresh(); monitor.start(); assert.equal(states.length,count);
});
test('timeout aborts, ignores late success and never overlaps a loader that ignores abort', async () => {
    const clock=new Clock(); const pending=Promise.withResolvers<{ ready: boolean }>(); let calls=0; let signal!: AbortSignal;
    const monitor=createConnectionMonitor({ clock, load: s=> { calls++; signal=s; return pending.promise; }, isReady:d=>d.ready, onState:()=>{} });
    monitor.start(); monitor.refresh(); await clock.advance(10000);
    assert.equal(signal.aborted,true); assert.equal(monitor.getState().failure,'timeout');
    await clock.advance(60000); monitor.refresh(); assert.equal(calls,1);
    pending.resolve({ready:true}); await flush(); assert.equal(monitor.getState().phase,'recovering');
    await clock.advance(0); assert.equal(calls,2); monitor.stop();
});
test('synchronous errors and abort rejection retry; stop suppresses late callbacks', async () => {
    const clock=new Clock(); let calls=0; let notifications=0;
    const pending=Promise.withResolvers<boolean>();
    const monitor=createConnectionMonitor({clock,load:()=>{calls++;if(calls===1)throw Error('offline');return pending.promise;},isReady:Boolean,onState:()=>{notifications++;}});
    monitor.start(); await flush(); assert.equal(monitor.getState().failure,'unavailable');
    await clock.advance(5000); assert.equal(calls,2); monitor.stop(); const count=notifications;
    pending.reject(Error('aborted')); await flush(); assert.equal(notifications,count);assert.equal(clock.jobs.size,0);
});
test('offline rendering retains navigation and stale content, disabling every mutation form', () => {
    const state=createInitialState(); state.connection={phase:'recovering',lastVerifiedAt:null,failure:'unavailable'};
    let html=renderMuseUi(state);
    for(const target of ['channels-menu','schedule-menu','settings-menu']) assert.ok(html.includes(`href="#${target}"`));
    assert.doesNotMatch(html,/0 channels|0 schedules|No credentials saved/);
    assert.match(html,/Sedang memulihkan koneksi/);
    assert.equal((html.match(/<form\b/g)||[]).length,(html.match(/<fieldset class="ytvid-form-fields" disabled>/g)||[]).length);
    state.connection.lastVerifiedAt=1000; state.channels.data.channels=[{id:'synthetic',title:'Synthetic channel',youtubeChannelId:'UC-synthetic',status:'connected'}];
    html=renderMuseUi(state);assert.match(html,/kedaluwarsa/);assert.match(html,/Synthetic channel/);
    state.connection.phase='ready';html=renderMuseUi(state);assert.doesNotMatch(html,/<fieldset[^>]* disabled>/);assert.doesNotMatch(html,/Sedang memulihkan koneksi/);
});
