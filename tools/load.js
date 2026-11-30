'use strict';
// A room's worth of phones against a running wall, through the public address: everything the venue Wi-Fi would
// send, from one IP. Refuses to run when real people are on the wall, and leaves a clean event behind.
// Usage: RW_URL=https://files.generect.com/wall RW_KEY=... node tools/load.js [phones=250] [seconds=45]
const BASE = String(process.env.RW_URL || '').replace(/\/+$/, '');
const KEY = process.env.RW_KEY || '';
const N = Number(process.argv[2]) || 250;
const SECONDS = Number(process.argv[3]) || 45;
const ROLES = ['be', 'fe', 'ai', 'data', 'design', 'biz'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lat = [];
const codes = {};
async function call(token, method, p, body, admin) {
  const t = Date.now();
  try {
    const r = await fetch(BASE + p, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { 'X-RW-Token': token } : {}), ...(admin ? { 'X-Admin-Key': KEY } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const b = await r.json().catch(() => ({}));
    lat.push(Date.now() - t);
    codes[r.status] = (codes[r.status] || 0) + 1;
    return { status: r.status, body: b };
  } catch (e) {
    codes.failed = (codes.failed || 0) + 1;
    return { status: 0, body: {} };
  }
}
async function phone(i, stopAt) {
  await sleep(Math.random() * 8000); // the room scans within a few seconds of each other
  const j = await call('', 'POST', '/api/join', { name: 'Load' + i, where: 'onsite', kind: 'solo', track: ['research', 'commerce', 'any'][i % 3], bring: [ROLES[i % 6]], need: [ROLES[(i + 3) % 6]] });
  const token = j.body.token;
  if (!token) return 'no token';
  let status = 'waiting';
  while (Date.now() < stopAt) {
    const r = await call(token, 'GET', '/api/state');
    if (r.body.me) status = r.body.me.status;
    if (status === 'proposed' && Math.random() < 0.5) await call(token, 'POST', '/api/confirm', {});
    await sleep(2500);
  }
  return status;
}
(async () => {
  if (!BASE || !KEY) throw new Error('set RW_URL and RW_KEY');
  const s = (await call('', 'GET', '/api/admin/state', null, true)).body;
  if (!s.people) throw new Error('cannot read the wall: wrong key?');
  if (s.people.some((p) => !p.demo && !/^(Load\d+|Probe)$/.test(p.name))) throw new Error('real people are on this wall, refusing to run');
  await call('', 'POST', '/api/admin/reset', { confirm: 'RESET' }, true);
  const stopAt = Date.now() + SECONDS * 1000;
  const jobs = [];
  for (let i = 0; i < N; i++) jobs.push(phone(i, stopAt));
  // two big screens and the host page poll too
  const extra = (async () => {
    while (Date.now() < stopAt) {
      await Promise.all([call('', 'GET', '/api/screen'), call('', 'GET', '/api/screen'), call('', 'GET', '/api/admin/state', null, true)]);
      await sleep(1500);
    }
  })();
  await sleep(12000);
  await call('', 'POST', '/api/admin/start', { sec: 0 }, true);
  const ends = await Promise.all(jobs);
  await extra;
  const end = (await call('', 'GET', '/api/admin/state', null, true)).body;
  const tally = {};
  for (const e of ends) tally[e] = (tally[e] || 0) + 1;
  await call('', 'POST', '/api/admin/reset', { confirm: 'RESET' }, true);
  const after = (await call('', 'GET', '/api/admin/state', null, true)).body;
  lat.sort((a, b) => a - b);
  const q = (p) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
  console.log(`${N} phones for ${SECONDS} s against ${BASE}`);
  console.log(`people on the wall ${end.people.length}, teams ${end.teams.length}, phones ended as ${JSON.stringify(tally)}`);
  console.log(`requests ${lat.length}: p50 ${q(0.5)} ms, p95 ${q(0.95)} ms, p99 ${q(0.99)} ms, max ${lat[lat.length - 1]} ms; answers by status ${JSON.stringify(codes)}`);
  console.log(`left behind: ${after.people.length} people, phase ${after.phase}`);
  const bad = Object.keys(codes).filter((c) => c !== '200' && c !== '409');
  console.log(bad.length || end.people.length !== N ? 'FAILED' : 'ok');
  process.exit(bad.length || end.people.length !== N ? 1 : 0);
})();
