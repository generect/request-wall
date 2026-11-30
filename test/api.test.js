'use strict';
// Runs the real server on a spare port with its own data folder and walks through what people do on the day.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KEY = 'test-key-0123456789abcdef';
let nextPort = 19300 + Math.floor(Math.random() * 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(env, dir) {
  const port = nextPort++;
  const data = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'rw-test-'));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, RW_PORT: String(port), RW_DATA: data, RW_ADMIN_KEY: KEY, RW_TICK_MS: '30', RW_PRESENT_MS: '60000', RW_EXPIRES: '2099-01-01T00:00:00Z', ...(env || {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errOut = '';
  child.stderr.on('data', (d) => (errOut += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + '/healthz');
      if (r.status === 200 || r.status === 410) break;
    } catch {}
    await sleep(30);
  }
  const srv = {
    base, data, child,
    errors: () => errOut,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    },
    async admin(method, p, body, key) {
      const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Admin-Key': key == null ? KEY : key }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    },
    user() {
      const u = {
        token: '', id: null,
        async call(method, p, body) {
          const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(u.token ? { 'X-RW-Token': u.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
          const b = await r.json().catch(() => ({}));
          if (b.token) u.token = b.token;
          if (b.me) u.id = b.me.id;
          return { status: r.status, body: b, headers: r.headers };
        },
        join(o) {
          return u.call('POST', '/api/join', { name: 'Ana', where: 'onsite', kind: 'solo', track: 'any', bring: ['be'], need: [], ...o });
        },
        state() {
          return u.call('GET', '/api/state');
        },
      };
      return u;
    },
    async settle(ms) {
      await sleep(ms || 120);
    },
    // every person is in at most one team, every team member exists, nobody is over the limit
    async check() {
      const s = (await srv.admin('GET', '/api/admin/state')).body;
      const where = new Map();
      for (const t of s.teams) {
        assert.ok(t.size <= s.settings.max, `team ${t.n} has ${t.size} people`);
        for (const m of t.members) {
          assert.ok(!where.has(m.id), `person ${m.id} is in two teams`);
          where.set(m.id, t.n);
        }
      }
      for (const p of s.people) {
        if (p.status === 'in' || p.status === 'proposed') assert.strictEqual(where.get(p.id), p.team, `person ${p.name} says team ${p.team}`);
        else assert.ok(!where.has(p.id), `person ${p.name} is ${p.status} but sits in team ${where.get(p.id)}`);
      }
      return s;
    },
  };
  return srv;
}
async function crowd(srv, n, mk) {
  const us = [];
  for (let i = 0; i < n; i++) {
    const u = srv.user();
    const r = await u.join({ name: 'P' + i, ...(mk ? mk(i) : {}) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    us.push(u);
  }
  return us;
}
const ROLES = ['be', 'fe', 'ai', 'data', 'design', 'biz'];

test('join: validation and clean input', async () => {
  const srv = await start();
  try {
    const u = srv.user();
    assert.strictEqual((await u.join({ name: '   ' })).status, 400);
    assert.strictEqual((await u.join({ bring: [] })).status, 400);
    assert.strictEqual((await u.join({ bring: ['hacker'] })).status, 400, 'unknown skills are dropped');
    let r = await fetch(srv.base + '/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
    assert.strictEqual(r.status, 400);
    r = await fetch(srv.base + '/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(20000) }) });
    assert.strictEqual(r.status, 400);
    const ok = await u.join({ name: '  <img src=x onerror=alert(1)>\u0000‮  ', idea: 'a'.repeat(500), contact: 'tg @ana', track: 'nonsense', bring: ['be', 'be', 'fe', 'ai', 'data'], challenges: ['tavily', 'bogus'] });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.me.name, '<img src=x onerror=alert', 'kept as text, cut to 24, control characters gone');
    assert.strictEqual(ok.body.me.idea.length, 100);
    assert.strictEqual(ok.body.me.track, 'any');
    assert.deepStrictEqual(ok.body.me.bring, ['be', 'fe', 'ai']);
    assert.deepStrictEqual(ok.body.me.challenges, ['tavily']);
    assert.match(ok.headers.get('set-cookie'), /rw=[0-9a-f]{32}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax/);
    // the cookie alone is enough
    const viaCookie = await fetch(srv.base + '/api/state', { headers: { Cookie: 'rw=' + u.token } });
    assert.strictEqual((await viaCookie.json()).me.id, u.id);
    assert.strictEqual((await fetch(srv.base + '/api/confirm', { method: 'POST' })).status, 401);
  } finally {
    await srv.stop();
  }
});

test('the main path: check in, countdown, teams, everyone confirms', async () => {
  const srv = await start();
  try {
    const us = await crowd(srv, 13, (i) => ({ bring: [ROLES[i % 6]], need: [ROLES[(i + 2) % 6]], track: ['research', 'commerce', 'any'][i % 3], contact: 'c' + i, idea: i === 0 ? 'An agent that books Bürgeramt slots' : '' }));
    let s = (await us[0].state()).body;
    assert.strictEqual(s.phase, 'checkin');
    assert.strictEqual(s.me.status, 'waiting');
    assert.strictEqual(s.counts.waiting, 13);
    assert.strictEqual(s.team, undefined);
    assert.strictEqual((await srv.admin('POST', '/api/admin/round')).status, 409, 'no rounds before matching starts');
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    s = await srv.check();
    assert.strictEqual(s.phase, 'matching');
    assert.strictEqual(s.people.filter((p) => p.status === 'proposed').length, 13, 'everyone got a proposal in the first round');
    for (const t of s.teams) assert.ok(t.size >= 2 && t.size <= 5);
    // before anyone confirms: names, skills and ideas are visible, contacts are not
    const mine = (await us[0].state()).body;
    assert.ok(mine.team.expiresAt > mine.now);
    assert.ok(mine.team.members.length >= 2);
    for (const m of mine.team.members) assert.strictEqual(m.contact, undefined);
    assert.ok(!JSON.stringify(mine).includes(us[1].token), 'no tokens of other people in my state');
    for (const u of us) assert.strictEqual((await u.call('POST', '/api/confirm', {})).status, 200);
    s = await srv.check();
    assert.strictEqual(s.people.filter((p) => p.status === 'in').length, 13);
    assert.ok(s.teams.every((t) => t.formed));
    const after = (await us[0].state()).body;
    for (const m of after.team.members) if (!m.me) assert.match(m.contact, /^c\d+$/, 'teammates who said yes see each other\'s contact');
    assert.strictEqual((await us[0].call('POST', '/api/confirm', {})).status, 409, 'confirming twice is refused');
    const screen = await (await fetch(srv.base + '/api/screen')).json();
    assert.strictEqual(screen.teamsTotal, s.teams.length);
    assert.ok(!JSON.stringify(screen).includes('Bürgeramt'), 'ideas never reach the big screen');
    assert.ok(!JSON.stringify(screen).includes('c1'), 'contacts never reach the big screen');
    assert.strictEqual(srv.errors(), '');
  } finally {
    await srv.stop();
  }
});

test('asking for another team: back to the pool, never the same people again', async () => {
  const srv = await start();
  try {
    const us = await crowd(srv, 4);
    await srv.admin('POST', '/api/admin/auto', { on: false });
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    const before = (await us[0].state()).body;
    const mates = before.team.members.filter((m) => !m.me).map((m) => m.id);
    assert.strictEqual(mates.length, 3);
    assert.strictEqual((await us[0].call('POST', '/api/decline', { reason: 'track' })).body.me.status, 'waiting');
    for (const u of us.slice(1)) await u.call('POST', '/api/confirm', {});
    // the team of three is below the target and open, but the person who left it must not come back
    await srv.admin('POST', '/api/admin/round');
    await srv.settle();
    let s = (await us[0].state()).body;
    assert.strictEqual(s.me.status, 'waiting');
    assert.strictEqual(s.me.declines, 1);
    // two newcomers: now there is someone else to team up with
    const late = await crowd(srv, 2);
    await srv.admin('POST', '/api/admin/round');
    await srv.settle();
    s = (await us[0].state()).body;
    const all = await srv.check();
    assert.strictEqual(all.stats.tally.reasons.track, 1);
    if (s.team) for (const m of s.team.members) assert.ok(mates.indexOf(m.id) < 0, 'proposed with people they already left');
    assert.ok(late.length);
  } finally {
    await srv.stop();
  }
});

test('no answer: the proposal runs out, the one who said yes is not left hanging', async () => {
  const srv = await start();
  try {
    await srv.admin('POST', '/api/admin/settings', { confirmSec: 1 });
    await srv.admin('POST', '/api/admin/auto', { on: false });
    const [a, b] = await crowd(srv, 2);
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    assert.strictEqual((await a.call('POST', '/api/confirm', {})).body.me.status, 'in');
    await sleep(1300);
    const sb = (await b.state()).body;
    assert.strictEqual(sb.me.status, 'away');
    assert.strictEqual(sb.me.missed, true);
    const sa = (await a.state()).body;
    assert.strictEqual(sa.me.status, 'waiting', 'back in the pool');
    assert.match(sa.me.note, /did not confirm/);
    assert.strictEqual(sa.team, undefined);
    assert.strictEqual((await b.call('POST', '/api/back', {})).body.me.status, 'waiting');
    const s = await srv.check();
    assert.strictEqual(s.teams.length, 0);
    assert.strictEqual(s.stats.tally.timeout, 1);
  } finally {
    await srv.stop();
  }
});

test('a team with gaps: gets the skill it asked for, can say "not a fit"', async () => {
  const srv = await start();
  try {
    await srv.admin('POST', '/api/admin/auto', { on: false });
    const lead = srv.user();
    const l = await lead.join({ name: 'Lead', kind: 'lead', teamSize: 3, bring: ['be', 'ai'], need: ['design'], track: 'commerce' });
    assert.strictEqual(l.body.me.status, 'in');
    assert.strictEqual(l.body.team.size, 3);
    assert.strictEqual(l.body.team.extra, 2);
    assert.deepStrictEqual(l.body.team.wants, ['design']);
    const designer = srv.user();
    await designer.join({ name: 'Des', bring: ['design'], track: 'commerce', contact: '@des' });
    const backend = srv.user();
    await backend.join({ name: 'Back', bring: ['be'] });
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    let d = (await designer.state()).body;
    assert.strictEqual(d.me.status, 'proposed');
    assert.strictEqual(d.team.n, l.body.team.n, 'the designer is proposed to the team that asked for design');
    assert.strictEqual((await backend.state()).body.me.status, 'waiting', 'the backend person is not pushed into a team that asked for design');
    await designer.call('POST', '/api/confirm', {});
    let ls = (await lead.state()).body;
    assert.strictEqual(ls.team.size, 4);
    assert.strictEqual(ls.team.members.find((m) => !m.me).contact, '@des');
    assert.strictEqual((await designer.call('POST', '/api/team/remove', { id: lead.id })).status, 403, 'only the lead removes people');
    assert.strictEqual((await lead.call('POST', '/api/team/remove', { id: designer.id })).status, 200);
    d = (await designer.state()).body;
    assert.strictEqual(d.me.status, 'waiting');
    assert.match(d.me.note, /another way/);
    await srv.admin('POST', '/api/admin/round');
    await srv.settle();
    d = (await designer.state()).body;
    assert.ok(!d.team || d.team.n !== l.body.team.n, 'not proposed to the team that removed them');
    // the lead walks away: the team is gone
    await designer.call('POST', '/api/confirm', {});
    await lead.call('POST', '/api/leave', { again: false });
    ls = (await lead.state()).body;
    assert.strictEqual(ls.me.status, 'out');
    await srv.check();
  } finally {
    await srv.stop();
  }
});

test('picking a team yourself: the list has no names, a full team says no', async () => {
  const srv = await start();
  try {
    await srv.admin('POST', '/api/admin/auto', { on: false });
    const us = await crowd(srv, 4, (i) => ({ name: 'Secret' + i }));
    const late = srv.user();
    assert.strictEqual((await late.call('GET', '/api/open-teams')).body.teams.length, 0);
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    for (const u of us) await u.call('POST', '/api/confirm', {});
    await late.join({ name: 'Late', bring: ['design'] });
    const list = (await late.call('GET', '/api/open-teams')).body.teams;
    assert.strictEqual(list.length, 1);
    assert.ok(!JSON.stringify(list).includes('Secret'), 'no names in the list of open teams');
    assert.deepStrictEqual(list[0].roles, ['be']);
    const j = await late.call('POST', '/api/team/join', { team: list[0].id });
    assert.strictEqual(j.body.me.status, 'in');
    assert.strictEqual(j.body.team.size, 5);
    const sixth = srv.user();
    await sixth.join({ name: 'Six' });
    assert.strictEqual((await sixth.call('POST', '/api/team/join', { team: list[0].id })).status, 409);
    assert.strictEqual((await sixth.call('GET', '/api/open-teams')).body.teams.length, 0);
    // a team closes itself: nobody else is added
    await late.call('POST', '/api/leave', { again: false });
    await us[0].call('POST', '/api/team/open', { open: false });
    assert.strictEqual((await sixth.call('POST', '/api/team/join', { team: list[0].id })).status, 409);
    await srv.admin('POST', '/api/admin/round');
    await srv.settle();
    assert.strictEqual((await sixth.state()).body.me.status, 'waiting');
    await srv.check();
  } finally {
    await srv.stop();
  }
});

test('leaving: back to the pool or out, and "we are complete" never enters the pool', async () => {
  const srv = await start();
  try {
    await srv.admin('POST', '/api/admin/auto', { on: false });
    const done = srv.user();
    const c = await done.call('POST', '/api/join', { name: 'Full', kind: 'complete' });
    assert.strictEqual(c.body.me.status, 'out');
    const us = await crowd(srv, 3);
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    for (const u of us) await u.call('POST', '/api/confirm', {});
    assert.strictEqual((await done.state()).body.team, undefined);
    assert.strictEqual((await us[0].call('POST', '/api/leave', { again: true })).body.me.status, 'waiting');
    assert.strictEqual((await us[1].call('POST', '/api/leave', { again: false })).body.me.status, 'out');
    await srv.settle();
    const last = (await us[2].state()).body;
    assert.strictEqual(last.me.status, 'waiting', 'a team of one is not a team');
    assert.strictEqual((await us[1].call('POST', '/api/back', {})).body.me.status, 'waiting');
    const back = await done.call('POST', '/api/back', {});
    assert.strictEqual(back.status, 409);
    assert.strictEqual(back.body.needProfile, true);
    assert.strictEqual((await us[2].call('POST', '/api/sorted', {})).body.me.status, 'out');
    await srv.check();
  } finally {
    await srv.stop();
  }
});

test('only phones that are on the page get matched', async () => {
  const srv = await start({ RW_PRESENT_MS: '300' });
  try {
    await srv.admin('POST', '/api/admin/auto', { on: false });
    const us = await crowd(srv, 4);
    await sleep(450);
    await us[0].state();
    await us[1].state();
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle(100);
    const s = await srv.check();
    assert.strictEqual(s.people.filter((p) => p.status === 'proposed').length, 2, 'the two who kept the page open');
    assert.strictEqual(s.people.filter((p) => p.status === 'waiting').length, 2);
  } finally {
    await srv.stop();
  }
});

test('host: key, settings, moving people, hiding, dissolving, rehearsal, clean event', async () => {
  const srv = await start();
  try {
    assert.strictEqual((await srv.admin('GET', '/api/admin/state', null, '')).status, 403);
    assert.strictEqual((await srv.admin('GET', '/api/admin/state', null, 'wrong')).status, 403);
    assert.strictEqual((await fetch(srv.base + '/api/admin/state?k=' + KEY)).status, 200);
    await srv.admin('POST', '/api/admin/settings', { target: 3, max: 4, spots: ['Table 1', 'Table 2'], title: 'Dry run' });
    await srv.admin('POST', '/api/admin/auto', { on: false });
    const us = await crowd(srv, 9, (i) => ({ name: 'N' + i }));
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    let s = await srv.check();
    assert.deepStrictEqual(s.teams.map((t) => t.size).sort(), [3, 3, 3]);
    assert.deepStrictEqual(s.teams.map((t) => t.spot), ['Table 1', 'Table 2', 'Table 1']);
    const screen = await (await fetch(srv.base + '/api/screen')).json();
    assert.strictEqual(screen.title, 'Dry run');
    for (const u of us) await u.call('POST', '/api/confirm', {});
    await sleep(800);
    const scr = await (await fetch(srv.base + '/api/screen')).json();
    assert.ok(scr.teams.length === 3 && scr.teams.every((t) => t.members.every((m) => m.name === null)), 'no names on the big screen unless the host turns them on');
    assert.ok(!JSON.stringify(scr).includes('N1'));
    await srv.admin('POST', '/api/admin/settings', { showNames: true });
    await sleep(800);
    const scr2 = await (await fetch(srv.base + '/api/screen')).json();
    assert.ok(scr2.teams.every((t) => t.members.every((m) => /^N\d$/.test(m.name))), 'first names appear once the host says so');
    // move one person by hand, then try to overfill
    const t1 = s.teams[0];
    const t2 = s.teams[1];
    const mover = t2.members[0].id;
    assert.strictEqual((await srv.admin('POST', '/api/admin/move', { id: mover, team: t1.n })).status, 200);
    s = await srv.check();
    assert.strictEqual(s.teams.find((t) => t.n === t1.n).size, 4);
    assert.strictEqual((await srv.admin('POST', '/api/admin/move', { id: t2.members[1].id, team: t1.n })).status, 409, 'a full team stays full');
    assert.strictEqual((await srv.admin('POST', '/api/admin/move', { id: mover, team: null })).status, 200);
    // hide: the person is gone and locked out
    const victim = us[0];
    await srv.admin('POST', '/api/admin/hide', { id: victim.id });
    assert.strictEqual((await victim.state()).status, 403);
    await srv.settle();
    s = await srv.check();
    const t3 = s.teams[s.teams.length - 1];
    await srv.admin('POST', '/api/admin/dissolve', { team: t3.id });
    s = await srv.check();
    assert.ok(!s.teams.some((t) => t.id === t3.id));
    // rehearsal builders answer by themselves and can be removed in one go
    const made = (await srv.admin('POST', '/api/admin/demo', { n: 30 })).body.made;
    assert.strictEqual(made, 30);
    await srv.admin('POST', '/api/admin/round');
    await sleep(600);
    s = await srv.check();
    assert.ok(s.people.filter((p) => p.demo).length === 30);
    assert.ok((await (await fetch(srv.base + '/api/screen')).json()).demo);
    assert.strictEqual(s.stats.people, 8, 'the numbers leave rehearsal builders and removed people out');
    const dropped = (await srv.admin('POST', '/api/admin/demo', { drop: true })).body.dropped;
    assert.strictEqual(dropped, 30);
    s = await srv.check();
    assert.strictEqual(s.people.filter((p) => p.demo).length, 0);
    // a clean event: everything archived, wall empty, old phones start over
    assert.strictEqual((await srv.admin('POST', '/api/admin/reset', {})).status, 400);
    assert.strictEqual((await srv.admin('POST', '/api/admin/reset', { confirm: 'RESET' })).status, 200);
    s = await srv.check();
    assert.strictEqual(s.people.length, 0);
    assert.strictEqual(s.settings.title, 'Dry run', 'settings survive');
    assert.strictEqual((await us[1].state()).body.me, undefined);
    assert.strictEqual(fs.readdirSync(srv.data).filter((f) => /^event-1-/.test(f)).length, 1);
    assert.strictEqual(srv.errors(), '');
  } finally {
    await srv.stop();
  }
});

test('a restart in the middle keeps people, teams and tokens', async () => {
  let srv = await start();
  const us = await crowd(srv, 6, (i) => ({ name: 'R' + i }));
  await srv.admin('POST', '/api/admin/auto', { on: false });
  await srv.admin('POST', '/api/admin/start', { sec: 0 });
  await srv.settle();
  for (const u of us.slice(0, 5)) await u.call('POST', '/api/confirm', {});
  const before = await srv.check();
  await srv.stop();
  const tokens = us.map((u) => u.token);
  srv = await start(null, srv.data);
  try {
    const after = await srv.check();
    assert.deepStrictEqual(after.teams.map((t) => [t.n, t.members.map((m) => [m.id, m.state])]), before.teams.map((t) => [t.n, t.members.map((m) => [m.id, m.state])]));
    const u = srv.user();
    u.token = tokens[0];
    assert.strictEqual((await u.state()).body.me.status, 'in');
    assert.strictEqual(after.phase, 'matching');
  } finally {
    await srv.stop();
  }
});

test('wrap up: two answers per person, counts on the screen', async () => {
  const srv = await start();
  try {
    await srv.admin('POST', '/api/admin/auto', { on: false });
    const us = await crowd(srv, 4);
    const loner = srv.user();
    await srv.admin('POST', '/api/admin/start', { sec: 0 });
    await srv.settle();
    for (const u of us) await u.call('POST', '/api/confirm', {});
    await srv.admin('POST', '/api/admin/phase', { phase: 'wrap' });
    assert.strictEqual((await loner.join({ name: 'Late' })).status, 409, 'nobody new joins during the wrap up');
    assert.strictEqual((await us[0].call('POST', '/api/wrap', { submitted: 'yes', without: 'no' })).status, 200);
    assert.strictEqual((await us[1].call('POST', '/api/wrap', { submitted: 'no', without: 'banana' })).body.me.wrap.without, null);
    await sleep(800);
    const screen = await (await fetch(srv.base + '/api/screen')).json();
    assert.deepStrictEqual([screen.wrap.asked, screen.wrap.answered, screen.wrap.submitted], [4, 2, 1]);
    const st = (await srv.admin('GET', '/api/admin/export')).body;
    assert.strictEqual(st.wrap.without.no, 1);
    assert.ok(!JSON.stringify(st).includes('P0'), 'the export has counts, not names');
  } finally {
    await srv.stop();
  }
});

test('a host who once joined from the same browser and was removed still runs the room', async () => {
  const srv = await start();
  try {
    const [u] = await crowd(srv, 1);
    await srv.admin('POST', '/api/admin/hide', { id: u.id, hidden: true });
    assert.strictEqual((await u.state()).status, 403, 'the removed person is out of the phone page');
    const r = await fetch(srv.base + '/api/admin/state', { headers: { 'X-Admin-Key': KEY, 'X-RW-Token': u.token, Cookie: 'rw=' + u.token } });
    assert.strictEqual(r.status, 200, 'the host key works whatever person the browser carries');
    const w = await fetch(srv.base + '/api/admin/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Key': KEY, Cookie: 'rw=' + u.token }, body: JSON.stringify({ where: 'Room B' }) });
    assert.strictEqual(w.status, 200);
    const bad = await fetch(srv.base + '/api/admin/state', { headers: { 'X-Admin-Key': 'wrong', Cookie: 'rw=' + u.token } });
    assert.strictEqual(bad.status, 403, 'and without the key nothing changes');
  } finally {
    await srv.stop();
  }
});

test('networking bingo: off by default, counts only, nine squares, numbers on the screen', async () => {
  const srv = await start();
  try {
    const [u, v] = await crowd(srv, 2, (i) => ({ need: i ? [] : ['design'] }));
    let s = (await u.state()).body;
    assert.strictEqual(s.settings.bingo, false, 'off until the host turns it on');
    assert.strictEqual(s.settings.bingoSquares.length, 9);
    assert.strictEqual((await srv.admin('POST', '/api/admin/settings', { bingoSquares: ['a', 'b'] })).status, 400, 'nine squares or nothing');
    assert.strictEqual((await srv.admin('POST', '/api/admin/settings', { bingo: true, bingoSquares: ['1', '2', '3', '4', 'Brings {need}', '6', '7', '8', '9'] })).status, 200);
    s = (await u.state()).body;
    assert.strictEqual(s.settings.bingo, true);
    assert.strictEqual(s.settings.bingoSquares[4], 'Brings {need}');
    // the phone sends counts only; a name sent along is dropped, impossible numbers are clamped
    let r = await u.call('POST', '/api/bingo', { marks: 4, lines: 1, names: { 0: 'Mira' } });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.me.bingo, { marks: 4, lines: 1 });
    r = await v.call('POST', '/api/bingo', { marks: 2, lines: 5 });
    assert.deepStrictEqual(r.body.me.bingo, { marks: 2, lines: 0 }, 'no line with fewer than three marks');
    assert.deepStrictEqual((await v.call('POST', '/api/bingo', { marks: 99, lines: 99 })).body.me.bingo, { marks: 9, lines: 8 });
    assert.strictEqual((await srv.user().call('POST', '/api/bingo', { marks: 1 })).status, 401, 'only people on the wall');
    await sleep(800);
    const screen = await (await fetch(srv.base + '/api/screen')).json();
    assert.deepStrictEqual([screen.bingo.on, screen.bingo.players, screen.bingo.bingos, screen.bingo.full], [true, 2, 2, 1]);
    const ex = (await srv.admin('GET', '/api/admin/export')).body;
    assert.strictEqual(ex.bingo.players, 2);
    assert.ok(!JSON.stringify((await srv.admin('GET', '/api/admin/state')).body).includes('Mira'), 'names from the card never reach the server');
    // rehearsal builders play too, the export counts real people only
    await srv.admin('POST', '/api/admin/demo', { n: 30 });
    await sleep(800);
    assert.ok((await (await fetch(srv.base + '/api/screen')).json()).bingo.players >= 2);
    assert.strictEqual((await srv.admin('GET', '/api/admin/export')).body.bingo.players, 2);
  } finally {
    await srv.stop();
  }
});

test('a scheduled start runs by itself, rounds repeat without the host', async () => {
  const srv = await start();
  try {
    await srv.admin('POST', '/api/admin/settings', { roundEvery: 5 });
    const us = await crowd(srv, 3);
    const at = Date.now() + 400;
    await srv.admin('POST', '/api/admin/start', { at });
    let s = (await us[0].state()).body;
    assert.strictEqual(s.phase, 'checkin');
    assert.strictEqual(s.startAt, at);
    await sleep(650);
    s = (await us[0].state()).body;
    assert.strictEqual(s.phase, 'matching');
    assert.strictEqual(s.me.status, 'proposed');
    assert.ok(s.nextRoundAt > s.now);
  } finally {
    await srv.stop();
  }
});

test('after the event: everything personal is deleted, counts stay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-test-'));
  let srv = await start(null, dir);
  await crowd(srv, 3, (i) => ({ name: 'Gone' + i }));
  await srv.admin('POST', '/api/admin/reset', { confirm: 'RESET' });
  await crowd(srv, 2, (i) => ({ name: 'Gone' + i }));
  await srv.stop();
  assert.ok(fs.existsSync(path.join(dir, 'state.json')));
  srv = await start({ RW_EXPIRES: '2020-01-01T00:00:00Z' }, dir);
  try {
    assert.strictEqual((await fetch(srv.base + '/')).status, 410);
    assert.strictEqual((await fetch(srv.base + '/api/state')).status, 410);
    assert.strictEqual((await srv.admin('GET', '/api/admin/state')).status, 410);
    const left = fs.readdirSync(dir);
    assert.ok(!left.some((f) => /^state|^event-/.test(f)), 'state and archives are gone: ' + left.join(', '));
    for (const f of left) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes('Gone'), f + ' still has a name in it');
    assert.ok(left.indexOf('stats.json') >= 0);
  } finally {
    await srv.stop();
  }
});

test('static pages are served with a strict content policy', async () => {
  const srv = await start();
  try {
    for (const p of ['/', '/screen', '/admin', '/privacy', '/base.css', '/play.css', '/play.js', '/screen.css', '/screen.js', '/admin.css', '/admin.js', '/qr.svg', '/img/generect.svg', '/fonts/murs-dark.otf']) {
      const r = await fetch(srv.base + p);
      assert.strictEqual(r.status, 200, p);
      assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
      assert.match(r.headers.get('x-robots-tag'), /noindex/);
    }
    assert.strictEqual((await fetch(srv.base + '/../server.js')).status, 404);
    assert.strictEqual((await fetch(srv.base + '/data/state.json')).status, 404);
    for (const f of ['play.html', 'screen.html', 'admin.html', 'privacy.html']) {
      const html = fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
      assert.ok(!/ style=|<style|onclick=|<script>(?!<)/.test(html), f + ' has inline style or script, the policy would block it');
    }
  } finally {
    await srv.stop();
  }
});
