/**
 * Refresh "Where to watch" (streaming) data — v3.5
 *
 * Fetches US watch providers (powered by JustWatch) from TMDB for every movie
 * and writes a compact lookup to data/streaming-us.json. Run daily by the
 * companion GitHub Action (.github/workflows/refresh-streaming.yml).
 *
 * Credential: read from TMDB_KEY env var, argv[2], or .tmdb_key. TMDB offers
 * TWO credential types and this script accepts EITHER, so a mix-up can't break
 * the job:
 *   - v3 "API Key"            -> 32 hex chars      -> sent as ?api_key=
 *   - v4 "API Read Access Token" -> long JWT (eyJ…) -> sent as Authorization: Bearer
 * In the Action the credential comes from the encrypted Secrets store — it is
 * NEVER committed and never ships to the browser. (This file lives in .github/
 * so it is committed for CI; it contains no secret. It must NOT live under any
 * folder named "scripts/", which .gitignore excludes.)
 *
 * Protecting good listings (Dec 2026): a failed lookup is never treated as "this
 * movie has no listings".
 *   - Lookup failed            -> keep the listing already in the file.
 *   - TMDB says "none in US"   -> remove the listing.
 *   - Too many lookups failed, or too many listings vanished at once
 *                              -> write NOTHING and exit non-zero, so the run
 *                                 goes red and the last good file stays.
 * Tests: test/refresh.js
 *
 * Usage:
 *   TMDB_KEY=xxxx node .github/refresh-streaming.js
 *   node .github/refresh-streaming.js <CREDENTIAL>
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const REGION = 'US';
const REPO_ROOT = path.resolve(__dirname, '..'); // .github -> repo root
const MOVIES_FILE = path.join(REPO_ROOT, 'data/movies.js');
const OUT_FILE = path.join(REPO_ROOT, 'data/streaming-us.json');
const CONCURRENCY = 15;          // polite parallelism (TMDB allows ~50/s)
const RETRIES = 2;                // extra tries per movie after the first
const REQUEST_TIMEOUT_MS = 15000; // a hung connection counts as a failed lookup

// Limits, set from 181 daily files (Jun 26 - Dec 22, 2026). On a normal day at
// most 4 of ~4,475 listings vanished; the one bad day (Jul 16) lost 24.
const MAX_FAILED_SHARE = 0.10;    // of all movies looked up
const MAX_VANISHED_SHARE = 0.02;  // of listings already in the file (~89 today)

const API_KEY = (process.env.TMDB_KEY || process.argv[2] || readKeyFile() || '').trim();
if (!API_KEY) {
    console.error('No TMDB credential. Set the TMDB_KEY env var, pass it as an argument, or add a .tmdb_key file.');
    process.exit(1);
}

// Decide which auth style the supplied credential needs. A v4 read token is a
// JWT (starts "eyJ", contains dots, and is long); anything else is treated as a
// classic v3 api_key.
const USE_BEARER = /^eyJ/.test(API_KEY) || API_KEY.includes('.') || API_KEY.length > 45;
console.log(`Auth mode: ${USE_BEARER ? 'v4 Bearer token' : 'v3 api_key'} (credential length ${API_KEY.length}).`);

function readKeyFile() {
    try { return fs.readFileSync(path.join(REPO_ROOT, '.tmdb_key'), 'utf8'); }
    catch (e) { return ''; }
}

// Load movie ids from the existing static data file.
function loadMovies() {
    const content = fs.readFileSync(MOVIES_FILE, 'utf8');
    const start = content.indexOf('[');
    const end = content.lastIndexOf(']');
    return JSON.parse(content.substring(start, end + 1));
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Surface the FIRST real failure once, so a silent "0 with US data" run becomes
// diagnosable (e.g. "HTTP 401 {status_message:Invalid API key...}").
let firstErrorLogged = false;
function logFirstError(msg) {
    if (firstErrorLogged) return;
    firstErrorLogged = true;
    console.error('First TMDB error: ' + msg);
}

// One HTTP request. Resolves to { ok:true, payload } for a definite answer from
// TMDB, or { ok:false, status, error } when we learned nothing about the movie.
function requestOnce(id) {
    return new Promise((resolve) => {
        const base = `https://api.themoviedb.org/3/movie/${id}/watch/providers`;
        const url = USE_BEARER ? base : `${base}?api_key=${API_KEY}`;
        const options = { timeout: REQUEST_TIMEOUT_MS };
        if (USE_BEARER) options.headers = { Authorization: 'Bearer ' + API_KEY, Accept: 'application/json' };

        const fail = (error, status) => resolve({ ok: false, status: status || 0, error });
        const req = https.get(url, options, (res) => {
            let data = '';
            res.on('data', c => data += c);
            res.on('error', e => fail('connection dropped: ' + e.message));
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(data); } catch (e) { /* handled below */ }
                const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

                if (res.statusCode === 200 && isObject(json) && isObject(json.results)) {
                    return resolve({ ok: true, payload: json });
                }
                // TMDB's own "no such movie" (code 34) is a real answer, not an outage.
                if (res.statusCode === 404 && isObject(json) && json.status_code === 34) {
                    return resolve({ ok: true, payload: { results: {} } });
                }
                fail(`HTTP ${res.statusCode} ${String(data).slice(0, 180)}`, res.statusCode);
            });
        });
        req.on('timeout', () => req.destroy(new Error(`no response in ${REQUEST_TIMEOUT_MS / 1000}s`)));
        req.on('error', e => fail('network ' + e.message));
    });
}

async function fetchProviders(id) {
    for (let attempt = 0; ; attempt++) {
        const result = await requestOnce(id);
        if (result.ok) return result;
        logFirstError(result.error);
        if (attempt >= RETRIES) return result;
        // 429 = rate limited: wait longer before the retry
        await sleep((result.status === 429 ? 1500 : 400) * (attempt + 1));
    }
}

// Provider arrays come sorted-ish; respect display_priority and de-dupe names.
function names(arr) {
    if (!Array.isArray(arr)) return [];
    return arr
        .slice()
        .sort((a, b) => (a.display_priority || 0) - (b.display_priority || 0))
        .map(p => p.provider_name)
        .filter((n, i, a) => n && a.indexOf(n) === i);
}

function buildEntry(payload) {
    const us = payload && payload.results && payload.results[REGION];
    if (!us) return null;
    const stream = names(us.flatrate);
    const free = names((us.free || []).concat(us.ads || []));
    const rent = names(us.rent);
    const buy = names(us.buy);
    if (!us.link && !stream.length && !free.length && !rent.length && !buy.length) return null;
    const entry = { link: us.link || '' };
    if (stream.length) entry.stream = stream;
    if (free.length) entry.free = free;
    if (rent.length) entry.rent = rent;
    if (buy.length) entry.buy = buy;
    return entry;
}

// The listings we already have. A missing file is a first run. A damaged file
// stops the run: without it we can't tell which listings need protecting.
function loadPrevious() {
    if (!fs.existsSync(OUT_FILE)) return {};
    try {
        const prev = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
        if (prev && typeof prev === 'object' && !Array.isArray(prev)) return prev;
    } catch (e) { /* fall through */ }
    stop('The existing listings file is damaged, so it cannot be used to protect good listings.');
}

// "::error::" / "::warning::" make GitHub show the line on the run's summary page.
function stop(reason) {
    console.error(`::error::${reason} Nothing was written; the last good data is unchanged.`);
    process.exit(1);
}

async function main() {
    const previous = loadPrevious();
    const ids = [...new Set(loadMovies().map(m => m.id))]; // movies.js has 2 repeated ids
    if (!ids.length) stop('The movie list is empty.');
    const maxFailed = Math.floor(ids.length * MAX_FAILED_SHARE);
    console.log(`Loaded ${ids.length} movies. Fetching ${REGION} providers…`);

    const out = {};
    const failed = [];    // no usable answer from TMDB
    const vanished = [];  // had a listing; TMDB now definitely says none
    let done = 0, cursor = 0;

    async function worker() {
        // Once over the limit nothing will be written, so stop asking.
        while (cursor < ids.length && failed.length <= maxFailed) {
            const id = ids[cursor++];
            const result = await fetchProviders(id);
            if (!result.ok) {
                failed.push(id);
                if (previous[id]) out[id] = previous[id];
            } else {
                const entry = buildEntry(result.payload);
                if (entry) out[id] = entry;
                else if (previous[id]) vanished.push(id);
            }
            done++;
            if (done % 250 === 0) console.log(`  ${done}/${ids.length} (${failed.length} failed)`);
        }
    }

    const workers = [];
    for (let w = 0; w < CONCURRENCY; w++) workers.push(worker());
    await Promise.all(workers);

    if (failed.length > maxFailed) {
        stop(`${failed.length} of the ${done} lookups made failed (limit ${maxFailed}). `
            + 'See "First TMDB error" above; if it says 401, check the TMDB_KEY secret.');
    }
    const maxVanished = Math.floor(Object.keys(previous).length * MAX_VANISHED_SHARE);
    if (vanished.length > maxVanished) {
        stop(`${vanished.length} listings vanished at once (limit ${maxVanished}), which looks like a TMDB fault.`);
    }
    const total = Object.keys(out).length;
    if (total === 0) stop(`0 of ${ids.length} movies returned ${REGION} data.`);

    // Stable numeric key order so daily diffs stay small and readable.
    const sorted = {};
    Object.keys(out).map(Number).sort((a, b) => a - b).forEach(k => { sorted[k] = out[k]; });

    // Write to a side file, then swap it in, so an interrupted run can't leave half a file.
    const tmp = OUT_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(sorted));
    fs.renameSync(tmp, OUT_FILE);

    if (failed.length) {
        const kept = failed.filter(id => previous[id]).length;
        console.log(`::warning::${failed.length} lookups failed; kept the earlier listing for ${kept} of them. Movie ids: ${failed.slice(0, 50).join(', ')}`);
    }
    if (vanished.length) console.log(`Removed ${vanished.length} listings TMDB no longer has: ${vanished.join(', ')}`);
    console.log(`Wrote ${OUT_FILE}: ${total}/${ids.length} movies have US listings.`);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
