'use strict';
// Team matching for Request Wall. Pure functions: no I/O, no clock, no randomness, so the same room gives the same teams.
//
// A person here is { id, track: 'research'|'commerce'|'any', bring: [role], need: [role], challenges: [id],
//   idea: bool, where: 'onsite'|'remote', joinedAt, waits }.
// One round does three things, in this order:
//   1. fill: open teams (existing teams with gaps, and formed teams below the target size) take the people they miss;
//   2. form: everyone left is split into new teams of about `target` people (never more than `max`);
//   3. leftover: a single person nobody could be paired with goes to the best team that still has a free place.
// Hard rules: a team never exceeds `max`; nobody is put with someone they already walked away from.
// Soft rules (scored): cover different skills, give each person the skills they asked for, one track per team,
// at least one person on site, one idea per team, shared challenge picks.

const ROLES = ['be', 'fe', 'ai', 'data', 'design', 'biz'];
const BUILD = new Set(['be', 'fe', 'ai', 'data']);
const W = {
  role: 1.2, // each distinct skill in the team
  noBuilder: -4, // nobody who writes code
  need: 2, // share of a person's wishes the others cover
  needAny: 1, // "anyone is fine" is always satisfied
  mixed: -6, // per person on the minority track
  challenge: 0.6, // per pair that picked the same challenge
  idea1: 1, // exactly one idea owner
  ideaExtra: -1, // per extra idea owner
  noOnsite: -8, // hackathon rule: at least one member in the room
  avoid: -50, // per pair where one already left the other: effectively never
};

const has = (set, id) => !!set && (set instanceof Set ? set.has(id) : set.indexOf(id) >= 0);
function avoids(a, b) {
  return has(a.avoid, b.id) || has(b.avoid, a.id);
}
function trackOf(members) {
  let t = 'any';
  for (const m of members) {
    if (m.track === 'any') continue;
    if (t === 'any') t = m.track;
    else if (t !== m.track) return 'mixed';
  }
  return t;
}
function trackFits(team, c) {
  if (c.track === 'any') return true;
  const t = trackOf(team);
  return t === 'any' || t === c.track;
}

// How good a team is. `ctx` describes an existing team the members join: { covered: [roles its unregistered
// members bring], onsite: true when one of them is in the room }.
function score(members, ctx) {
  const n = members.length;
  if (!n) return 0;
  const covered = (ctx && ctx.covered) || [];
  let s = 0;
  const roles = new Set(covered);
  for (const m of members) for (const r of m.bring) roles.add(r);
  s += W.role * roles.size;
  let builder = false;
  for (const r of roles) if (BUILD.has(r)) builder = true;
  if (!builder) s += W.noBuilder;
  for (const m of members) {
    if (!m.need || !m.need.length) {
      s += W.needAny;
      continue;
    }
    const others = new Set(covered);
    for (const x of members) if (x !== m) for (const r of x.bring) others.add(r);
    let hit = 0;
    for (const r of m.need) if (others.has(r)) hit++;
    s += (W.need * hit) / m.need.length;
  }
  let research = 0;
  let commerce = 0;
  let owners = 0;
  let onsite = !!(ctx && ctx.onsite);
  for (const m of members) {
    if (m.track === 'research') research++;
    else if (m.track === 'commerce') commerce++;
    if (m.idea) owners++;
    if (m.where === 'onsite') onsite = true;
  }
  if (research && commerce) s += W.mixed * Math.min(research, commerce);
  if (owners === 1) s += W.idea1;
  else if (owners > 1) s += W.ideaExtra * (owners - 1);
  if (!onsite) s += W.noOnsite;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = members[i];
      const b = members[j];
      if (avoids(a, b)) s += W.avoid;
      if (a.challenges && b.challenges && a.challenges.length && b.challenges.length) {
        for (const c of a.challenges) {
          if (b.challenges.indexOf(c) >= 0) {
            s += W.challenge;
            break;
          }
        }
      }
    }
  }
  return s;
}

// Team sizes for n people: close to `target`, never above `max`, never a team of one.
function planSizes(n, target, max) {
  if (n < 2) return [];
  let k = Math.max(1, Math.round(n / target));
  while (Math.ceil(n / k) > max) k++;
  while (k > 1 && Math.floor(n / k) < 2) k--;
  const base = Math.floor(n / k);
  const rem = n - base * k;
  const out = [];
  for (let i = 0; i < k; i++) out.push(base + (i < rem ? 1 : 0));
  return out;
}

const byJoin = (a, b) => (a.joinedAt || 0) - (b.joinedAt || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// People who said "either track" go where they complete a team; a lone person on one track joins the other group
// rather than staying alone (the proposal tells them the tracks differ).
function splitTracks(pool, target, challengeTrack) {
  const g = { research: [], commerce: [] };
  const any = [];
  for (const p of pool) (p.track === 'any' ? any : g[p.track]).push(p);
  if (!g.research.length && !g.commerce.length) return any.length ? [any] : [];
  any.sort(byJoin);
  const want = (list) => (list.length === 1 ? 100 : (target - (list.length % target)) % target);
  for (const p of any) {
    let pick = null;
    if (challengeTrack && p.challenges && p.challenges.length) {
      const ts = new Set(p.challenges.map((c) => challengeTrack[c]).filter((t) => t === 'research' || t === 'commerce'));
      if (ts.size === 1) pick = [...ts][0];
    }
    if (pick && !g[pick].length) pick = null;
    if (!pick) {
      if (!g.research.length) pick = 'commerce';
      else if (!g.commerce.length) pick = 'research';
      else {
        const wr = want(g.research);
        const wc = want(g.commerce);
        pick = wr > wc ? 'research' : wc > wr ? 'commerce' : g.research.length <= g.commerce.length ? 'research' : 'commerce';
      }
    }
    g[pick].push(p);
  }
  if (g.research.length === 1 && g.commerce.length) {
    g.commerce.push(g.research.pop());
  } else if (g.commerce.length === 1 && g.research.length) {
    g.research.push(g.commerce.pop());
  }
  return [g.research, g.commerce].filter((x) => x.length);
}

function formGroup(people, o) {
  const sizes = planSizes(people.length, o.target, o.max);
  if (!sizes.length) return { teams: [], left: people.slice() };
  const freq = {};
  for (const p of people) for (const r of p.bring) freq[r] = (freq[r] || 0) + 1;
  const rarity = (p) => {
    let m = Infinity;
    for (const r of p.bring) m = Math.min(m, freq[r] || 0);
    return m;
  };
  // Seeds: one per team. People on site first (every team needs one), then idea owners, then the rarest skills.
  const order = people.slice().sort(
    (a, b) =>
      (a.where === 'onsite' ? 0 : 1) - (b.where === 'onsite' ? 0 : 1) ||
      (a.idea ? 0 : 1) - (b.idea ? 0 : 1) ||
      rarity(a) - rarity(b) ||
      byJoin(a, b),
  );
  const teams = sizes.map((cap) => ({ cap, members: [] }));
  const rest = [];
  for (const p of order) {
    const t = teams.find((x) => !x.members.length);
    if (t && !t.members.length) t.members.push(p);
    else rest.push(p);
  }
  rest.sort(byJoin);
  // Draft: the smallest team picks next, and takes the person who improves it most.
  while (rest.length) {
    let t = null;
    for (const x of teams) {
      if (x.members.length >= x.cap) continue;
      if (!t || x.members.length < t.members.length) t = x;
    }
    if (!t) break;
    const base = score(t.members);
    let bi = 0;
    let bd = -Infinity;
    for (let i = 0; i < rest.length; i++) {
      const d = score(t.members.concat(rest[i])) - base;
      if (d > bd + 1e-9) {
        bd = d;
        bi = i;
      }
    }
    t.members.push(rest.splice(bi, 1)[0]);
  }
  // Swaps between teams while the room as a whole gets better.
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (let i = 0; i < teams.length; i++) {
      for (let j = i + 1; j < teams.length; j++) {
        const A = teams[i].members;
        const B = teams[j].members;
        let cur = score(A) + score(B);
        for (let x = 0; x < A.length; x++) {
          for (let y = 0; y < B.length; y++) {
            const a = A[x];
            const b = B[y];
            A[x] = b;
            B[y] = a;
            const next = score(A) + score(B);
            if (next > cur + 1e-9) {
              cur = next;
              moved = true;
            } else {
              A[x] = a;
              B[y] = b;
            }
          }
        }
      }
    }
    if (!moved) break;
  }
  return { teams: teams.map((t) => t.members), left: rest };
}

function form(pool, o) {
  const out = { teams: [], left: [] };
  for (const group of splitTracks(pool, o.target, o.challengeTrack)) {
    const r = formGroup(group, o);
    for (const t of r.teams) out.teams.push(t);
    for (const p of r.left) out.left.push(p);
  }
  // A proposed team where two members already walked away from each other is not a team: split the pair off.
  const clean = [];
  for (const t of out.teams) {
    let bad = null;
    for (let i = 0; i < t.length && !bad; i++) for (let j = i + 1; j < t.length; j++) if (avoids(t[i], t[j])) bad = t[j];
    if (bad) {
      const keep = t.filter((x) => x !== bad);
      out.left.push(bad);
      if (keep.length >= 2 && !keep.some((a, i) => keep.some((b, j) => j > i && avoids(a, b)))) clean.push(keep);
      else for (const p of keep) out.left.push(p);
    } else clean.push(t);
  }
  out.teams = clean;
  return out;
}

// One matching round.
//   pool: people waiting right now.
//   open: [{ id, members: [person], extra, covered, onsite, wants: [role], seed: bool, cap, room, declined: [ids] }]
//     cap  = places this team takes in the fill step (up to the target size; for teams with gaps: all free places)
//     room = free places up to `max`, used only for a leftover single
//   o: { target, max, challengeTrack }
// Returns { joins: [{ team, id }], teams: [[id]], left: [id] }.
function round(pool, open, o) {
  const joins = [];
  let rest = pool.slice().sort(byJoin);
  const teams = open.map((t) => ({ ...t, members: t.members.slice() }));
  const ctxOf = (t) => ({ covered: t.covered || [], onsite: !!t.onsite });
  const allowed = (t, c) => {
    if (has(t.declined, c.id)) return false;
    if (has(c.declinedTeams, t.id)) return false;
    for (const m of t.members) if (avoids(m, c)) return false;
    return true;
  };
  const sizeOf = (t) => t.members.length + (t.extra || 0);
  // 1. fill: teams that asked for specific people first, then the smallest teams.
  const order = teams.slice().sort((a, b) => (a.seed ? 0 : 1) - (b.seed ? 0 : 1) || sizeOf(a) - sizeOf(b) || (a.n || 0) - (b.n || 0));
  for (const t of order) {
    let cap = Math.max(0, t.cap || 0);
    while (cap > 0 && rest.length) {
      const base = score(t.members, ctxOf(t));
      let best = null;
      let bd = -Infinity;
      for (const c of rest) {
        if (!allowed(t, c) || !trackFits(t.members, c)) continue;
        if (t.seed && t.wants && t.wants.length && !c.bring.some((r) => t.wants.indexOf(r) >= 0)) continue;
        const d = score(t.members.concat(c), ctxOf(t)) - base;
        if (d > bd + 1e-9) {
          bd = d;
          best = c;
        }
      }
      if (!best || bd < 0.5) break;
      joins.push({ team: t.id, id: best.id });
      t.members.push(best);
      t.room = Math.max(0, (t.room || 0) - 1);
      rest = rest.filter((x) => x !== best);
      cap--;
    }
  }
  // 2. new teams
  const formed = rest.length >= 2 ? form(rest, o) : { teams: [], left: rest };
  // 3. leftovers: best existing team with a free place; people who waited two rounds may cross tracks.
  const left = [];
  for (const c of formed.left.slice().sort(byJoin)) {
    let best = null;
    let bd = -Infinity;
    let kind = null;
    for (const t of teams) {
      if ((t.room || 0) <= 0 || !allowed(t, c)) continue;
      if (t.seed && t.wants && t.wants.length && !c.bring.some((r) => t.wants.indexOf(r) >= 0)) continue;
      if (!trackFits(t.members, c) && (c.waits || 0) < 2) continue;
      const d = score(t.members.concat(c), ctxOf(t)) - score(t.members, ctxOf(t));
      if (d > bd + 1e-9) {
        bd = d;
        best = t;
        kind = 'open';
      }
    }
    for (const t of formed.teams) {
      if (t.length >= o.max) continue;
      if (t.some((m) => avoids(m, c))) continue;
      if (!trackFits(t, c) && (c.waits || 0) < 2) continue;
      const d = score(t.concat(c)) - score(t);
      if (d > bd + 1e-9) {
        bd = d;
        best = t;
        kind = 'new';
      }
    }
    if (!best) left.push(c.id);
    else if (kind === 'new') best.push(c);
    else {
      joins.push({ team: best.id, id: c.id });
      best.members.push(c);
      best.room--;
    }
  }
  return { joins, teams: formed.teams.map((t) => t.map((p) => p.id)), left };
}

module.exports = { ROLES, W, score, planSizes, splitTracks, form, round, trackOf, trackFits, avoids };
