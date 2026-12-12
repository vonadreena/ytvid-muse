import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createInitialState } from '../../apps/muse-space/ui/actions.ts';
import { renderMuseUi } from '../../apps/muse-space/ui/render.ts';

test('all three destinations stay in the header before first runtime read and during outage', () => {
    const state = createInitialState();
    state.connection = { phase: 'recovering', lastVerifiedAt: null, failure: 'unavailable' };
    const html = renderMuseUi(state);
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    assert.doesNotMatch(html, /<aside|ytvid-sidebar/);
    for (const destination of ['channels-menu', 'schedule-menu', 'settings-menu']) {
        assert.match(header, new RegExp(`href="#${destination}"`));
        assert.ok(html.includes(`id="${destination}"`));
    }
    assert.equal((header.match(/class="ytvid-nav-item"/g) ?? []).length, 3);
    assert.doesNotMatch(header, /disabled|Runtime lokal/);
    assert.ok(html.indexOf('<footer') > html.lastIndexOf('</main>'));
    assert.match(html.slice(html.indexOf('<footer')), /Sedang memulihkan koneksi/);
});

test('footer distinguishes unverified, actual component failures and stale last verification', () => {
    const state = createInitialState();
    assert.doesNotMatch(renderMuseUi(state), /API: sehat|Worker: sehat/);
    state.connection = { phase: 'ready', lastVerifiedAt: 1000, failure: null };
    const runtime = { api: true, database: true, redis: false, worker: true };
    let html = renderMuseUi(state, runtime);
    assert.match(html, /Redis: tidak tersedia/);
    assert.match(html, /Worker: sehat/);
    assert.match(html, /datetime="1970-01-01T00:00:01.000Z"/);
    state.connection.phase = 'recovering';
    html = renderMuseUi(state, runtime);
    assert.match(html, /Worker: sehat \(data terakhir, kedaluwarsa\)/);
    assert.match(html, /<fieldset class="ytvid-form-fields" disabled>/);
    state.connection.lastVerifiedAt = null;
    assert.doesNotMatch(renderMuseUi(state, runtime), /Worker: sehat/);
});

test('layout footer stays in document flow and all destinations wrap with visible focus', () => {
    const css = readFileSync(new URL('../../apps/muse-space/ui/layout.css', import.meta.url), 'utf8');
    assert.match(css, /min-height: 100vh/);
    assert.match(css, /flex-direction: column/);
    assert.match(css, /\.ytvid-content \{ flex: 1;/);
    assert.match(css, /\.ytvid-header nav \{[^}]*flex-wrap: wrap/);
    assert.match(css, /:focus-visible/);
    assert.doesNotMatch(css, /position:\s*(fixed|absolute|sticky)|ytvid-sidebar/);
});
