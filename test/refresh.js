/**
 * Tests for the daily streaming refresh (.github/refresh-streaming.js).
 *
 * Each case copies the real script into a throwaway folder with a 200-movie
 * list, then runs it as the daily job does, against a local stand-in for TMDB
 * that can fail in chosen ways. Nothing here touches the real data file, needs
 * a TMDB key or uses the internet.
 *
 *   node test/refresh.js                 # test the current script
 *   node test/refresh.js path/to/old.js  # run the same cases on another version
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const SCRIPT = path.resolve(process.argv[2] || path.join(__dirname, '../.github/refresh-streaming.js'));
const COUNT = 200;                       // so the limits are 20 failed, 4 vanished
const IDS = Array.from({ length: COUNT }, (_, i) => i + 1);

// Loaded ahead of the script: sends its TMDB calls to the stand-in and speeds up waits.
const PRELOAD = `
const http = require('http'), https = require('https');
const realTimeout = global.setTimeout;
global.setTimeout = (fn, ms, ...a) => realTimeout(fn, (ms || 0) / 50, ...a);
https.get = (url, options, cb) => {
    const u = new URL(url);
    if (u.host !== 'api.themoviedb.org') throw new Error('unexpected host ' + u.host);
    const o = Object.assign({}, options);
    if (o.timeout) o.timeout = o.timeout / 50;
    return http.get('http://127.0.0.1:' + process.env.FAKE_PORT + u.pathname + u.search, o, cb);
};`;

const oldEntry = (id) => ({ link: 'https://old/' + id, stream: ['Old Service'] });
const newEntry = (id) => ({ link: 'https://new/' + id, stream: ['New Service'], rent: ['Rent Shop'] });
const oldFile = () => Object.fromEntries(IDS.map(id => [id, oldEntry(id)]));

const send = (res, code, body) => { res.statusCode = code; res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const good = (res, id) => send(res, 200, { id, results: { US: {
    link: 'https://new/' + id,
    flatrate: [{ provider_name: 'New Service', display_priority: 1 }],
    rent: [{ provider_name: 'Rent Shop', display_priority: 2 }]
} } });
const none = (res, id) => send(res, 200, { id, results: {} });
const e500 = (res) => send(res, 500, 'server error');

// answer(res, id, tryNumber) decides the reply. previous: object, raw string, or null for no file.
async function refresh(answer, { previous = oldFile(), movies = IDS.map(id => ({ id })), key = 'k'.repeat(32) } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-test-'));
    fs.mkdirSync(path.join(dir, '.github')); fs.mkdirSync(path.join(dir, 'data'));
    fs.copyFileSync(SCRIPT, path.join(dir, '.github/refresh-streaming.js'));
    fs.writeFileSync(path.join(dir, 'preload.js'), PRELOAD);
    fs.writeFileSync(path.join(dir, 'data/movies.js'), 'const MOVIES = ' + JSON.stringify(movies) + ';');
    const file = path.join(dir, 'data/streaming-us.json');
    const before = previous === null ? null : typeof previous === 'string' ? previous : JSON.stringify(previous);
    if (before !== null) fs.writeFileSync(file, before);

    const tries = {};
    const server = http.createServer((req, res) => {
        const id = Number(req.url.split('/')[3]);
        tries[id] = (tries[id] || 0) + 1;
        answer(res, id, tries[id]);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const child = spawn(process.execPath, ['-r', path.join(dir, 'preload.js'), path.join(dir, '.github/refresh-streaming.js')],
        { env: Object.assign({}, process.env, { TMDB_KEY: key, FAKE_PORT: String(server.address().port) }) });
    let log = '';
    child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
    const killer = setTimeout(() => { log += '\n[test] gave up waiting'; child.kill('SIGKILL'); }, 20000);
    const code = await new Promise(r => child.on('close', r));
    clearTimeout(killer);
    server.closeAllConnections(); server.close();

    const after = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    let data = null; try { data = JSON.parse(after); } catch (e) { /* not JSON */ }
    const files = fs.readdirSync(path.join(dir, 'data'));
    fs.rmSync(dir, { recursive: true, force: true });
    return { code, log, data: data || {}, untouched: after === before, tries, files };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const every = (ids, fn) => ids.every(fn);
let pass = 0, total = 0;
function ok(name, cond, r) {
    total++; if (cond) pass++;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}` + (cond || !r ? '' : `  <<< exit ${r.code}: ${r.log.trim().split('\n').slice(-2).join(' | ').slice(0, 220)}`));
}

(async () => {
    console.log('## Daily streaming refresh');
    let r;
    const upTo = (n) => (res, id) => id <= n ? e500(res) : good(res, id);

    r = await refresh(good);
    ok('normal day: every listing is updated', r.code === 0 && every(IDS, id => same(r.data[id], newEntry(id))), r);
    ok('no leftover temporary file', same(r.files.sort(), ['movies.js', 'streaming-us.json']), r);

    r = await refresh(upTo(10));
    ok('some lookups fail: those movies keep their earlier listing', r.code === 0 && every(IDS.slice(0, 10), id => same(r.data[id], oldEntry(id))), r);
    ok('some lookups fail: every other movie is still updated', every(IDS.slice(10), id => same(r.data[id], newEntry(id))), r);
    ok('some lookups fail: the run says so', /::warning::10 lookups failed; kept the earlier listing for 10/.test(r.log), r);

    r = await refresh(upTo(20));
    ok('exactly at the failure limit: still saves, nothing lost', r.code === 0 && Object.keys(r.data).length === COUNT, r);
    r = await refresh(upTo(21));
    ok('one over the failure limit: run fails, file untouched', r.code !== 0 && r.untouched, r);

    r = await refresh((res) => send(res, 401, { status_code: 7, status_message: 'Invalid API key' }));
    ok('rejected key: run fails, file untouched', r.code !== 0 && r.untouched && /401/.test(r.log), r);
    ok('rejected key: gives up early', Object.keys(r.tries).length < 60, r);

    r = await refresh((res, id, n) => id <= 100 && n === 1 ? e500(res) : good(res, id));
    ok('a brief blip is retried and recovers', r.code === 0 && every(IDS, id => same(r.data[id], newEntry(id))), r);
    r = await refresh((res, id, n) => id <= 100 && n <= 2 ? send(res, 429, 'slow down') : good(res, id));
    ok('"slow down" replies are retried and recover', r.code === 0 && every(IDS, id => same(r.data[id], newEntry(id))), r);

    r = await refresh((res, id) => id <= 3 ? none(res, id) : good(res, id));
    ok('TMDB says a movie left all US services: listing is removed', r.code === 0 && every([1, 2, 3], id => !(id in r.data)) && Object.keys(r.data).length === COUNT - 3, r);
    r = await refresh((res, id) => id === 1 ? send(res, 404, { success: false, status_code: 34, status_message: 'not found' }) : good(res, id));
    ok('TMDB says the movie no longer exists: listing is removed', r.code === 0 && !(1 in r.data), r);

    r = await refresh((res, id) => id <= 4 ? none(res, id) : good(res, id));
    ok('exactly at the vanished limit: saves', r.code === 0 && Object.keys(r.data).length === COUNT - 4, r);
    r = await refresh((res, id) => id <= 5 ? none(res, id) : good(res, id));
    ok('one over the vanished limit: run fails, file untouched', r.code !== 0 && r.untouched, r);

    const odd = {
        'an error page instead of data': (res) => send(res, 200, '<html>Bad gateway</html>'),
        'data with the listings part missing': (res) => send(res, 200, { success: true }),
        'an empty reply': (res) => send(res, 200, 'null'),
        'a "not found" page that is not from TMDB': (res) => send(res, 404, '<html>404</html>'),
        'a reply cut off halfway': (res) => { res.writeHead(200, { 'Content-Length': 500 }); res.write('{"id":1,"resu'); setTimeout(() => res.destroy(), 10); },
        'a connection that drops': (res) => res.destroy(),
        'a connection that hangs': () => { /* never answers */ }
    };
    for (const [name, reply] of Object.entries(odd)) {
        r = await refresh((res, id) => id <= 5 ? reply(res) : good(res, id));
        ok(`${name}: earlier listing kept`, r.code === 0 && every(IDS.slice(0, 5), id => same(r.data[id], oldEntry(id))) && same(r.data[6], newEntry(6)), r);
    }

    const without1 = oldFile(); delete without1[1];
    r = await refresh((res, id) => id === 1 ? e500(res) : good(res, id), { previous: without1 });
    ok('failed lookup with no earlier listing: nothing is made up', r.code === 0 && !(1 in r.data), r);
    r = await refresh(good, { previous: without1 });
    ok('a movie that gains listings is added', r.code === 0 && same(r.data[1], newEntry(1)), r);

    r = await refresh(good, { previous: null });
    ok('first run with no file yet: creates it', r.code === 0 && Object.keys(r.data).length === COUNT, r);
    r = await refresh(good, { previous: '{"1":{"link"' });
    ok('damaged existing file: run fails, file untouched', r.code !== 0 && r.untouched, r);

    r = await refresh(good, { movies: IDS.concat(1, 2).map(id => ({ id })) });
    ok('a movie listed twice is looked up once', r.code === 0 && r.tries[1] === 1 && r.tries[2] === 1, r);

    console.log(`\n${pass}/${total} checks passed`);
    process.exit(pass === total ? 0 : 1);
})().catch(e => { console.error('SUITE CRASHED:\n', e.stack || e.message); process.exit(2); });
