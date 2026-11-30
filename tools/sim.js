'use strict';
// A whole room of virtual builders against the real server: they join, keep the page open, answer proposals late,
// say no, fall asleep, leave. Checks the rules the whole time and reports how the room ends up and how fast the
// server answers. Time runs SCALE times faster than on the day, so the load is SCALE times heavier too.
// Usage: node tools/sim.js [people=200] [scale=5] [seed=1]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const N = Number(process.argv[2]) || 200;
const SCALE = Number(process.argv[3]) || 5;
let seed = Number(process.argv[4]) || 1;
const KEY = 'sim-key-0123456789abcdef';
const PORT = 19600 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${PORT}`;
const ROLES = ['be', 'fe', 'ai', 'data', 'design', 'biz'];
// a hackathon room is mostly engineers
const ROLE_W = [0.3, 0.14, 0.26, 0.12, 0.08, 0.1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const sec = (s) => (s * 1000) / SCALE;
function role() {
  let x = rnd();
  for (let i = 0; i < ROLES.length; i++) {
    x -= ROLE_W[i];
    if (x <= 0) return ROLES[i];
  }
  return 'be';
}
const lat = [];
let errors = 0;
async function call(token, method, p, body, admin) {
  const t = Date.now();
  try {
    const r = await fetch(BASE + p, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { 'X-RW-Token': token } : {}), ...(admin ? { 'X-Admin-Key': KEY } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const b = await r.json().catch(() => ({}));
    lat.push(Date.now() - t);
    if (r.status >= 500) errors++;
    return { status: r.status, body: b };
  } catch (e) {
    errors++;
    return { status: 0, body: {} };
  }
}
const broken = [];
async function check(tag) {
  const s = (await call('', 'GET', '/api/admin/state', null, true)).body;
  if (!s.teams) return null;
  const where = new Map();
  for (const t of s.teams) {
    if (t.size > s.settings.max) broken.push(`${tag}: team ${t.n} has ${t.size} people`);
    for (const m of t.members) {
      if (where.has(m.id)) broken.push(`${tag}: person in two teams`);
      where.set(m.id, t.n);
    }
  }
  for (const p of s.people) {
    const inTeam = p.status === 'in' || p.status === 'proposed';
    if (inTeam && where.get(p.id) !== p.team) broken.push(`${tag}: ${p.status} person has no seat in team ${p.team}`);
    if (!inTeam && where.has(p.id)) broken.push(`${tag}: ${p.status} person sits in team ${where.get(p.id)}`);
  }
  return s;
}

async function builder(i, stopAt, lateBy) {
  await sleep(lateBy);
  const kindRoll = rnd();
  const kind = kindRoll < 0.06 ? 'complete' : kindRoll < 0.16 ? 'lead' : 'solo';
  const bring = [role()];
  if (rnd() < 0.45) {
    const r = role();
    if (bring.indexOf(r) < 0) bring.push(r);
  }
  const tr = rnd();
  const profile = {
    name: 'B' + i, where: rnd() < 0.9 ? 'onsite' : 'remote', kind, track: tr < 0.4 ? 'research' : tr < 0.72 ? 'commerce' : 'any', bring,
    need: rnd() < 0.3 ? [] : [role()], idea: rnd() < 0.25 ? 'idea ' + i : '', contact: rnd() < 0.6 ? '@b' + i : '', teamSize: 2 + Math.floor(rnd() * 3),
    challenges: rnd() < 0.3 ? [['tavily', 'stackgini', 'idealo', 'boris', 'norma'][Math.floor(rnd() * 5)]] : [],
  };
  const j = await call('', 'POST', '/api/join', profile);
  const token = j.body.token;
  if (!token) return { kind, joined: false };
  const sleepy = rnd() < 0.1; // locks the phone for a while
  let picky = 0; // how this person answers this proposal: 80% yes, 12% another team, 8% never look
  let decideAt = 0;
  let seenTeam = null;
  let state = j.body;
  while (Date.now() < stopAt) {
    if (sleepy && rnd() < 0.02) await sleep(sec(60 + rnd() * 90));
    const r = await call(token, 'GET', '/api/state');
    if (r.status === 200) state = r.body;
    const me = state.me;
    if (me && me.status === 'proposed' && state.team) {
      if (seenTeam !== state.team.id) {
        seenTeam = state.team.id;
        picky = rnd();
        decideAt = Date.now() + sec(3 + rnd() * 35);
      }
      if (Date.now() >= decideAt) {
        if (picky < 0.8) await call(token, 'POST', '/api/confirm', {});
        else if (picky < 0.92) await call(token, 'POST', '/api/decline', { reason: ['track', 'skills', 'idea', 'other'][Math.floor(rnd() * 4)] });
        // the rest never answer: the proposal runs out
        if (picky >= 0.92) decideAt = Infinity;
      }
    } else if (me && me.status === 'away') {
      await sleep(sec(5 + rnd() * 30));
      await call(token, 'POST', '/api/back', {});
    } else if (me && me.status === 'in' && rnd() < 0.00015) {
      await call(token, 'POST', '/api/leave', { again: rnd() < 0.7 });
    }
    await sleep(sec(2.5));
  }
  return { kind, joined: true, final: state.me && state.me.status };
}

(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-sim-'));
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, RW_PORT: String(PORT), RW_DATA: data, RW_ADMIN_KEY: KEY, RW_TICK_MS: String(Math.round(1000 / SCALE)), RW_PRESENT_MS: String(Math.round(45000 / SCALE)), RW_EXPIRES: '2099-01-01T00:00:00Z' },
    stdio: ['ignore', 'inherit', 'pipe'],
  });
  let stderr = '';
  srv.stderr.on('data', (d) => (stderr += d));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(BASE + '/healthz')).ok) break;
    } catch {}
    await sleep(50);
  }
  // the day, scaled: 45 s rounds, 120 s to answer, a 60 s countdown
  await call('', 'POST', '/api/admin/settings', { roundEvery: Math.max(5, Math.round(45 / SCALE)), confirmSec: Math.round(120 / SCALE), countdownSec: 0 }, true);
  const checkinFor = sec(180); // people trickle in for three minutes before the start
  const runFor = sec(600); // then ten minutes of matching
  const stopAt = Date.now() + checkinFor + runFor;
  const early = Math.round(N * 0.82);
  const jobs = [];
  for (let i = 0; i < N; i++) jobs.push(builder(i, stopAt, i < early ? rnd() * checkinFor * 0.95 : checkinFor + rnd() * runFor * 0.6));
  await sleep(checkinFor);
  await call('', 'POST', '/api/admin/start', { sec: 0 }, true);
  const t0 = Date.now();
  const marks = [60, 120, 180, 300, 420, 600];
  const timeline = [];
  for (const m of marks) {
    await sleep(Math.max(0, t0 + sec(m) - Date.now() - 50));
    const s = await check('t+' + m);
    if (!s) continue;
    const solo = s.people.filter((p) => p.kind === 'solo');
    timeline.push({ sec: m, joined: s.people.length, solo: solo.length, inTeam: solo.filter((p) => p.status === 'in').length, deciding: solo.filter((p) => p.status === 'proposed').length, waiting: solo.filter((p) => p.status === 'waiting').length, away: solo.filter((p) => p.status === 'away').length, out: solo.filter((p) => p.status === 'out').length, teams: s.teams.filter((t) => t.formed).length });
  }
  await Promise.all(jobs);
  const s = await check('end');
  const st = (await call('', 'GET', '/api/admin/export', null, true)).body;
  srv.kill('SIGTERM');
  lat.sort((a, b) => a - b);
  const q = (p) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
  console.log(`\n${N} builders, time x${SCALE}`);
  console.table(timeline);
  console.log('team sizes:', JSON.stringify(st.sizes), '| teams:', st.teams, '| mixed tracks:', st.mixedTrackTeams, '| no one on site:', st.teamsWithoutOnsite);
  console.log('tally:', JSON.stringify(st.tally));
  console.log('median seconds to team (scaled back to the day):', st.secondsToTeamMedian == null ? 'n/a' : Math.round(st.secondsToTeamMedian * SCALE));
  console.log(`requests: ${lat.length}, p50 ${q(0.5)} ms, p95 ${q(0.95)} ms, p99 ${q(0.99)} ms, max ${lat[lat.length - 1]} ms, failed ${errors}`);
  if (stderr.trim()) console.log('SERVER ERRORS:\n' + stderr.slice(0, 2000));
  if (broken.length) console.log('BROKEN RULES:\n' + [...new Set(broken)].join('\n'));
  const loose = s ? s.people.filter((p) => p.kind === 'solo' && p.status === 'waiting').length : -1;
  console.log(broken.length || stderr.trim() || errors ? 'FAILED' : `ok, ${loose} solo builders still waiting at the end`);
  process.exit(broken.length || stderr.trim() || errors ? 1 : 0);
})();
