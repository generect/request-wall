'use strict';
const test = require('node:test');
const assert = require('node:assert');
const m = require('../lib/match');

let seq = 0;
function person(o) {
  seq++;
  return { id: 'p' + seq, track: 'any', bring: ['be'], need: [], challenges: [], idea: false, where: 'onsite', joinedAt: seq, waits: 0, avoid: [], declinedTeams: [], ...o };
}
// deterministic pseudo-random room
function room(n, seed, mix) {
  let s = seed;
  const r = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const roles = m.ROLES;
  const out = [];
  for (let i = 0; i < n; i++) {
    const bring = [roles[Math.floor(r() * roles.length)]];
    if (r() < 0.4) {
      const x = roles[Math.floor(r() * roles.length)];
      if (bring.indexOf(x) < 0) bring.push(x);
    }
    const need = r() < 0.3 ? [] : [roles[Math.floor(r() * roles.length)]];
    const t = r();
    out.push(person({
      bring, need, track: t < (mix ? mix[0] : 0.4) ? 'research' : t < (mix ? mix[1] : 0.75) ? 'commerce' : 'any',
      where: r() < 0.9 ? 'onsite' : 'remote', idea: r() < 0.3, challenges: r() < 0.3 ? [['tavily', 'idealo', 'boris'][Math.floor(r() * 3)]] : [],
    }));
  }
  return out;
}
const O = { target: 4, max: 5, challengeTrack: { tavily: 'research', idealo: 'commerce', boris: 'any' } };
const byId = (pool) => Object.fromEntries(pool.map((p) => [p.id, p]));

test('planSizes: near the target, never above max, never a team of one', () => {
  assert.deepStrictEqual(m.planSizes(0, 4, 5), []);
  assert.deepStrictEqual(m.planSizes(1, 4, 5), []);
  assert.deepStrictEqual(m.planSizes(2, 4, 5), [2]);
  assert.deepStrictEqual(m.planSizes(3, 4, 5), [3]);
  assert.deepStrictEqual(m.planSizes(5, 4, 5), [5]);
  assert.deepStrictEqual(m.planSizes(6, 4, 5), [3, 3]);
  assert.deepStrictEqual(m.planSizes(7, 4, 5), [4, 3]);
  assert.deepStrictEqual(m.planSizes(10, 4, 5), [4, 3, 3]);
  for (let n = 2; n <= 400; n++) {
    for (const target of [2, 3, 4, 5]) {
      const s = m.planSizes(n, target, 5);
      assert.strictEqual(s.reduce((a, b) => a + b, 0), n, `sum for ${n}/${target}`);
      assert.ok(Math.max(...s) <= 5, `max for ${n}/${target}`);
      assert.ok(Math.min(...s) >= 2, `min for ${n}/${target}`);
    }
  }
});

test('round: everyone lands in exactly one team, sizes 2..5', () => {
  for (const n of [2, 3, 5, 9, 17, 40, 121, 300]) {
    for (const seed of [1, 7, 42]) {
      const pool = room(n, seed);
      const res = m.round(pool, [], O);
      const seen = new Set();
      for (const t of res.teams) {
        assert.ok(t.length >= 2 && t.length <= 5, `size ${t.length} for n=${n}`);
        for (const id of t) {
          assert.ok(!seen.has(id), 'nobody twice');
          seen.add(id);
        }
      }
      for (const id of res.left) {
        assert.ok(!seen.has(id));
        seen.add(id);
      }
      assert.strictEqual(seen.size, n, `all ${n} accounted for`);
      assert.ok(res.left.length <= 1, `at most one person left over, got ${res.left.length} for n=${n} seed=${seed}`);
    }
  }
});

test('round: one person alone stays in the pool', () => {
  const res = m.round([person({})], [], O);
  assert.deepStrictEqual(res.teams, []);
  assert.strictEqual(res.left.length, 1);
});

test('round: tracks are not mixed when both tracks have enough people', () => {
  const pool = room(120, 3);
  const map = byId(pool);
  const res = m.round(pool, [], O);
  const mixed = res.teams.filter((t) => m.trackOf(t.map((id) => map[id])) === 'mixed');
  assert.strictEqual(mixed.length, 0);
});

test('round: a lone person on one track joins the other track instead of waiting alone', () => {
  const pool = [person({ track: 'research' }), person({ track: 'commerce' }), person({ track: 'commerce' }), person({ track: 'commerce' })];
  const res = m.round(pool, [], O);
  assert.strictEqual(res.teams.length, 1);
  assert.strictEqual(res.teams[0].length, 4);
});

test('round: every team gets someone on site when there are enough of them', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const pool = room(80, seed);
    // make remote people a real share: every third
    pool.forEach((p, i) => (p.where = i % 3 === 0 ? 'remote' : 'onsite'));
    const map = byId(pool);
    const res = m.round(pool, [], O);
    for (const t of res.teams) assert.ok(t.some((id) => map[id].where === 'onsite'), 'team has someone on site');
  }
});

test('round: skills are spread, not stacked', () => {
  // 8 backend + 8 designers must not end up as backend-only and design-only teams
  const pool = [];
  for (let i = 0; i < 8; i++) pool.push(person({ bring: ['be'], need: ['design'] }));
  for (let i = 0; i < 8; i++) pool.push(person({ bring: ['design'], need: ['be'] }));
  const map = byId(pool);
  const res = m.round(pool, [], O);
  for (const t of res.teams) {
    const roles = new Set(t.flatMap((id) => map[id].bring));
    assert.strictEqual(roles.size, 2, 'both skills in every team');
  }
});

test('round: idea owners are spread across teams', () => {
  const pool = [];
  for (let i = 0; i < 12; i++) pool.push(person({ idea: i < 3, bring: [m.ROLES[i % 6]] }));
  const map = byId(pool);
  const res = m.round(pool, [], O);
  assert.strictEqual(res.teams.length, 3);
  for (const t of res.teams) assert.strictEqual(t.filter((id) => map[id].idea).length, 1);
});

test('round: people who walked away from each other are never proposed together again', () => {
  const a = person({});
  const b = person({});
  a.avoid = [b.id];
  let res = m.round([a, b], [], O);
  assert.deepStrictEqual(res.teams, [], 'two people who avoid each other form no team');
  assert.strictEqual(res.left.length, 2);
  const pool = room(30, 9);
  pool[0].avoid = [pool[1].id, pool[2].id, pool[3].id];
  const map = byId(pool);
  res = m.round(pool, [], O);
  for (const t of res.teams) {
    if (t.indexOf(pool[0].id) < 0) continue;
    for (const id of t) assert.ok(pool[0].avoid.indexOf(id) < 0, 'avoided teammate was proposed again');
  }
  assert.ok(map);
});

test('round: a team with gaps gets the skills it asked for first', () => {
  const lead = person({ bring: ['be', 'ai'], need: ['fe'], track: 'commerce' });
  const fe = person({ bring: ['fe'], track: 'commerce' });
  const others = [person({ bring: ['be'] }), person({ bring: ['biz'] }), person({ bring: ['data'] })];
  const open = [{ id: 't1', n: 1, members: [lead], extra: 2, seed: true, wants: ['fe'], cap: 2, room: 2, declined: [] }];
  const res = m.round([fe, ...others], open, O);
  assert.deepStrictEqual(res.joins, [{ team: 't1', id: fe.id }], 'only the frontend person joins the team that asked for frontend');
  assert.strictEqual(res.teams.length, 1);
  assert.strictEqual(res.teams[0].length, 3);
});

test('round: a team that asked for a skill does not get a person without it', () => {
  const lead = person({ bring: ['be'], need: ['design'] });
  const open = [{ id: 't1', n: 1, members: [lead], extra: 1, seed: true, wants: ['design'], cap: 3, room: 3, declined: [] }];
  const res = m.round([person({ bring: ['biz'] })], open, O);
  assert.deepStrictEqual(res.joins, []);
  assert.strictEqual(res.left.length, 1);
});

test('round: open teams below the target are filled before new teams form', () => {
  const t1 = [person({ bring: ['be'] }), person({ bring: ['fe'] })];
  const open = [{ id: 't1', n: 1, members: t1, extra: 0, seed: false, wants: [], cap: 2, room: 3, declined: [] }];
  const res = m.round([person({ bring: ['design'] }), person({ bring: ['biz'] })], open, O);
  assert.strictEqual(res.joins.length, 2);
  assert.deepStrictEqual(res.teams, []);
});

test('round: a single leftover joins a team that still has a free place, but never a full one', () => {
  const full = [1, 2, 3, 4, 5].map(() => person({}));
  const four = [1, 2, 3, 4].map(() => person({}));
  const open = [
    { id: 'full', n: 1, members: full, extra: 0, seed: false, wants: [], cap: 0, room: 0, declined: [] },
    { id: 'four', n: 2, members: four, extra: 0, seed: false, wants: [], cap: 0, room: 1, declined: [] },
  ];
  const late = person({ bring: ['design'] });
  const res = m.round([late], open, O);
  assert.deepStrictEqual(res.joins, [{ team: 'four', id: late.id }]);
});

test('round: nobody is proposed to a team they declined, or that removed them', () => {
  const t1 = [person({}), person({})];
  const late = person({ bring: ['design'], declinedTeams: ['t1'] });
  let res = m.round([late], [{ id: 't1', n: 1, members: t1, extra: 0, seed: false, wants: [], cap: 2, room: 3, declined: [] }], O);
  assert.deepStrictEqual(res.joins, []);
  const other = person({ bring: ['design'] });
  res = m.round([other], [{ id: 't1', n: 1, members: t1, extra: 0, seed: false, wants: [], cap: 2, room: 3, declined: [other.id] }], O);
  assert.deepStrictEqual(res.joins, []);
});

test('round: track is respected when filling, relaxed only after two rounds of waiting', () => {
  const t1 = [person({ track: 'commerce' }), person({ track: 'commerce' })];
  const mk = () => [{ id: 't1', n: 1, members: t1, extra: 0, seed: false, wants: [], cap: 2, room: 3, declined: [] }];
  const fresh = person({ track: 'research' });
  assert.deepStrictEqual(m.round([fresh], mk(), O).joins, []);
  const patient = person({ track: 'research', waits: 2 });
  assert.strictEqual(m.round([patient], mk(), O).joins.length, 1);
});

test('round: same room in, same teams out', () => {
  const a = m.round(room(60, 11), [], O);
  seq -= 60;
  const b = m.round(room(60, 11), [], O);
  assert.deepStrictEqual(a, b);
});

test('round: 400 people take well under a second', () => {
  const pool = room(400, 5);
  const t = Date.now();
  m.round(pool, [], O);
  assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms`);
});
