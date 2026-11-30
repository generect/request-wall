'use strict';
// Request Wall: team matching for a hackathon (Agentic Hackathon, AI Agents Berlin, 27 Nov 2026).
// Builders open the page from a QR code, answer four questions (solo or team, track, what they bring, who they
// look for) and get a team of up to five. Matching runs in rounds: open teams take the people they miss, the rest
// are split into new teams, and everyone says "I'm in" or asks for another team. A big screen shows the room.
// The host runs it from /admin, from anywhere: nothing here needs a person on site except a projector.
// No dependencies. State lives in memory and is snapshotted to data/state.json.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const match = require('./lib/match');

const PORT = Number(process.env.RW_PORT) || 9296;
const BASE = String(process.env.RW_BASE || '').replace(/\/+$/, ''); // public path prefix behind the proxy, e.g. /wall
const SECURE = process.env.RW_SECURE === '1';
const PUB = path.join(__dirname, 'public');
const DATA = process.env.RW_DATA || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA, 'state.json');
const KEY_FILE = path.join(DATA, 'admin.key');
const EVENTS_FILE = path.join(DATA, 'events.jsonl');
const STATS_FILE = path.join(DATA, 'stats.json');
const TICK_MS = Number(process.env.RW_TICK_MS) || 1000;
const EXPIRES = Date.parse(process.env.RW_EXPIRES || '2026-12-04T00:00:00+01:00');
const PRESENT_MS = Number(process.env.RW_PRESENT_MS) || 45000; // a phone that asked for state this recently is "here"
const MAX_PEOPLE = 1500;
const ROLES = match.ROLES;
const ROLE_NAMES = { be: 'Backend', fe: 'Frontend', ai: 'AI and agents', data: 'Data and ML', design: 'Design and product', biz: 'Business and pitch' };
const TRACKS = ['research', 'commerce'];
const REASONS = ['track', 'skills', 'idea', 'other'];

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
let ADMIN_KEY = process.env.RW_ADMIN_KEY || (fs.existsSync(KEY_FILE) ? fs.readFileSync(KEY_FILE, 'utf8').trim() : '');
if (!ADMIN_KEY) {
  ADMIN_KEY = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(KEY_FILE, ADMIN_KEY + '\n', { mode: 0o600 });
}

const DEFAULTS = {
  title: 'Agentic Hackathon',
  where: 'The Delta Campus, Berlin',
  target: 4, // team size the matcher aims for
  max: 5, // hackathon rule
  roundEvery: 45, // seconds between rounds
  confirmSec: 120, // time to answer a proposal
  countdownSec: 60, // "teams form in 0:60" before the first round
  showNames: false, // first names on the big screen. Off unless the organiser asks: the room was promised that names stay inside the team
  meetHint: 'Hold your phone up so your team can spot the number',
  // networking bingo on the phone while people wait for the start: find a person for each square, talk, add their first name.
  // The names stay on the phone; the server only counts marks and lines. {need} becomes the skills the person looks for.
  bingo: false,
  bingoSquares: [
    'Has shipped an agent other people use',
    'Is on the other track',
    'Has built an MCP server',
    'Came solo today',
    'Brings {need}',
    'Has an idea for a partner challenge',
    'Let an agent buy or book something for them',
    'First hackathon ever',
    'Moved to Berlin this year',
  ],
  spots: [], // optional meeting points, handed out to teams in order
  trackNames: { research: 'Research Agents', commerce: 'Agentic Commerce' },
  challenges: [
    { id: 'tavily', name: 'Research Agents', by: 'Tavily', track: 'research' },
    { id: 'stackgini', name: 'Agents with Taste', by: 'Stackgini', track: 'research' },
    { id: 'idealo', name: "Build Something We Didn't Expect", by: 'idealo', track: 'commerce' },
    { id: 'boris', name: 'Trust Boris', by: 'Affinidi', track: 'any' },
    { id: 'norma', name: 'Ship agent code your team can defend', by: 'Norma', track: 'any' },
  ],
};

let DELETE_ON = new Date(EXPIRES).toISOString().slice(0, 10);
try {
  DELETE_ON = new Date(EXPIRES).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Europe/Berlin' });
} catch {}
const now = () => Date.now();
const rid = (n) => crypto.randomBytes(n).toString('hex');

// ---------- state ----------
function freshState(prev) {
  return {
    ev: prev ? prev.ev + 1 : 1,
    v: 1,
    phase: 'checkin', // checkin | matching | closed | wrap
    startAt: null, // when the first round runs (countdown on the screen)
    matchingAt: null,
    closedAt: null,
    nextRoundAt: null,
    auto: true,
    settings: prev ? { ...DEFAULTS, ...prev.settings } : { ...DEFAULTS },
    people: {},
    teams: {},
    nextTeam: 1,
    rounds: [],
    tally: { joined: 0, proposed: 0, confirmed: 0, declined: 0, timeout: 0, left: 0, selfJoin: 0, removed: 0, reasons: {} },
  };
}
let S;
try {
  S = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  S.settings = { ...DEFAULTS, ...S.settings };
} catch {
  S = freshState(null);
}
const byToken = new Map();
function reindex() {
  byToken.clear();
  for (const p of Object.values(S.people)) byToken.set(p.token, p);
}
reindex();

let saveTimer = null;
function writeState() {
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(S), { mode: 0o600 });
  fs.renameSync(tmp, STATE_FILE);
}
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      writeState();
    } catch (e) {
      console.error(new Date().toISOString(), 'save failed', e.message);
    }
  }, 250);
}
let screenCache = null;
function bump() {
  S.v++;
  screenCache = null;
  save();
}
// Event log for the numbers afterwards: what happened and when, never who (no names, contacts or ideas).
function log(e, d) {
  const line = JSON.stringify({ t: now(), ev: S.ev, e, ...d }) + '\n';
  fs.appendFile(EVENTS_FILE, line, { mode: 0o600 }, () => {});
}

// ---------- input ----------
function cleanText(s, max) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
function pick(list, allowed, max) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const x of list) if (typeof x === 'string' && allowed.indexOf(x) >= 0 && out.indexOf(x) < 0 && out.length < max) out.push(x);
  return out;
}
function readProfile(b) {
  const kind = ['solo', 'lead', 'complete'].indexOf(b.kind) >= 0 ? b.kind : 'solo';
  const out = {
    name: cleanText(b.name, 24),
    where: b.where === 'remote' ? 'remote' : 'onsite',
    kind,
    track: TRACKS.indexOf(b.track) >= 0 ? b.track : 'any',
    challenges: pick(b.challenges, S.settings.challenges.map((c) => c.id), 3),
    bring: pick(b.bring, ROLES, kind === 'lead' ? 6 : 3),
    need: pick(b.need, ROLES, 6),
    idea: cleanText(b.idea, 100),
    contact: cleanText(b.contact, 60),
    teamSize: kind === 'lead' ? Math.min(S.settings.max - 1, Math.max(2, Math.round(Number(b.teamSize)) || 2)) : 1,
    agent: b.agent === true,
  };
  if (!out.name) return { error: 'Tell us your first name' };
  if (kind !== 'complete' && !out.bring.length) return { error: 'Pick at least one thing you bring' };
  return { profile: out };
}

// ---------- people and teams ----------
const present = (p, t) => t - (p.lastSeen || 0) < PRESENT_MS;
const liveTeams = () => Object.values(S.teams).filter((t) => !t.dissolved);
const teamOf = (p) => (p.team && S.teams[p.team] && !S.teams[p.team].dissolved ? S.teams[p.team] : null);
const insOf = (t) => t.members.filter((m) => m.state === 'in');
const headcount = (t) => t.members.length + (t.extra || 0);
const formed = (t) => !!t.lead || insOf(t).length >= 2;
function matchPerson(p) {
  return {
    id: p.id, track: p.track, bring: p.bring, need: p.need, challenges: p.challenges, idea: !!p.idea, where: p.where,
    joinedAt: p.joinedAt, waits: p.waits || 0, avoid: p.avoid || [], declinedTeams: p.declinedTeams || [],
  };
}
function removeMember(t, pid) {
  t.members = t.members.filter((m) => m.id !== pid);
}
function requeue(p, note) {
  p.status = 'waiting';
  p.team = null;
  p.note = note || null;
  p.waitFrom = now();
}
function dissolve(t, note) {
  t.dissolved = true;
  t.dissolvedAt = now();
  for (const m of t.members) {
    const p = S.people[m.id];
    if (p && p.team === t.id) requeue(p, note);
  }
  t.members = [];
}
function avoidEachOther(p, t) {
  p.avoid = p.avoid || [];
  for (const m of t.members) if (m.id !== p.id && p.avoid.indexOf(m.id) < 0) p.avoid.push(m.id);
  p.declinedTeams = p.declinedTeams || [];
  if (p.declinedTeams.indexOf(t.id) < 0) p.declinedTeams.push(t.id);
}
function newTeam(memberIds, opts) {
  const t = now();
  const id = 't' + S.nextTeam;
  const team = {
    id, n: S.nextTeam++, members: [], lead: null, extra: 0, wants: [], open: true,
    createdAt: t, formedAt: null, round: S.rounds.length, spot: null, dissolved: false, ...opts,
  };
  const spots = S.settings.spots || [];
  if (spots.length) team.spot = spots[(team.n - 1) % spots.length];
  S.teams[id] = team;
  for (const pid of memberIds) propose(team, S.people[pid], 'round');
  return team;
}
function propose(team, p, by) {
  const t = now();
  team.members.push({ id: p.id, state: 'proposed', at: t, by, expiresAt: t + S.settings.confirmSec * 1000 });
  p.status = 'proposed';
  p.team = team.id;
  p.note = null;
  p.proposals = (p.proposals || 0) + 1;
  S.tally.proposed++;
}
function admit(team, p, by) {
  const t = now();
  const m = team.members.find((x) => x.id === p.id);
  if (m) {
    m.state = 'in';
    m.inAt = t;
  } else team.members.push({ id: p.id, state: 'in', at: t, inAt: t, by });
  p.status = 'in';
  p.team = team.id;
  p.note = null;
  p.missed = false;
  if (!p.inAt) p.inAt = t;
  if (!team.formedAt && formed(team)) team.formedAt = t;
}

function runRound(kind) {
  const t = now();
  const pool = Object.values(S.people).filter((p) => p.status === 'waiting' && p.kind === 'solo' && !p.hidden && present(p, t));
  const open = [];
  for (const team of liveTeams()) {
    if (!team.open || !formed(team)) continue;
    const size = headcount(team);
    const room = S.settings.max - size;
    if (room <= 0) continue;
    const members = team.members.map((m) => S.people[m.id]).filter(Boolean).map(matchPerson);
    open.push({
      id: team.id, n: team.n, members, extra: team.extra || 0, seed: !!team.lead, wants: team.wants || [],
      cap: team.lead ? room : Math.max(0, S.settings.target - size), room, declined: team.declined || [],
    });
  }
  const challengeTrack = {};
  for (const c of S.settings.challenges) challengeTrack[c.id] = c.track;
  const res = match.round(pool.map(matchPerson), open, { target: S.settings.target, max: S.settings.max, challengeTrack });
  for (const j of res.joins) propose(S.teams[j.team], S.people[j.id], 'round');
  for (const ids of res.teams) newTeam(ids);
  for (const id of res.left) S.people[id].waits = (S.people[id].waits || 0) + 1;
  const rec = { n: S.rounds.length + 1, at: t, kind, pool: pool.length, joins: res.joins.length, teams: res.teams.length, left: res.left.length };
  if (pool.length) {
    S.rounds.push(rec);
    if (S.rounds.length > 400) S.rounds.shift();
    log('round', rec);
    bump();
  }
  return rec;
}

function expireProposals(t) {
  let changed = false;
  for (const team of liveTeams()) {
    for (const m of team.members.slice()) {
      if (m.state !== 'proposed' || m.expiresAt > t) continue;
      const p = S.people[m.id];
      removeMember(team, m.id);
      if (p) {
        p.status = 'away';
        p.team = null;
        p.missed = true;
        p.declinedTeams = p.declinedTeams || [];
        if (p.declinedTeams.indexOf(team.id) < 0) p.declinedTeams.push(team.id);
      }
      S.tally.timeout++;
      log('timeout', { team: team.n });
      changed = true;
    }
  }
  return changed;
}
// A team needs two confirmed people (or a lead who brought a team). When the others say no or never answer,
// the one who stayed goes back to the pool first in line.
function repairTeams(t) {
  let changed = false;
  for (const team of liveTeams()) {
    if (team.lead) {
      if (!team.members.some((m) => m.id === team.lead)) {
        dissolve(team, 'That team is no longer looking. We are finding you a new one');
        changed = true;
      }
      continue;
    }
    if (team.members.length < 2) {
      dissolve(team, 'Your teammates did not confirm. We are finding you a new team');
      changed = true;
      continue;
    }
    if (!team.formedAt && insOf(team).length >= 2) {
      team.formedAt = t;
      changed = true;
    }
  }
  return changed;
}

// ---------- rehearsal bots ----------
// Demo builders exist only for a rehearsal: they stay "present" and answer proposals by themselves. The admin page
// and the big screen say so while any are left, so a real event cannot run with them unnoticed.
const DEMO_NAMES = ['Ana', 'Jonas', 'Yuki', 'Lev', 'Mira', 'Tobi', 'Sofia', 'Pavel', 'Ruth', 'Omar', 'Felix', 'Hanna', 'Sam', 'Ilya', 'Marta', 'Raj',
  'Priya', 'Tom', 'Lena', 'Matteo', 'Alex', 'Nora', 'Emil', 'Zoe', 'Kai', 'Lina', 'Ben', 'Ida', 'Max', 'Eva', 'Noah', 'Mia', 'Finn', 'Lea', 'Paul', 'Jule',
  'Timo', 'Rosa', 'Jan', 'Ada'];
function seedDemo(n) {
  const t = now();
  const r = () => Math.random();
  const some = (arr, k) => arr.slice().sort(() => r() - 0.5).slice(0, k);
  let made = 0;
  for (let i = 0; i < n && Object.keys(S.people).length < MAX_PEOPLE; i++) {
    const lead = r() < 0.08;
    const p = {
      id: rid(5), token: rid(16), demo: true, name: DEMO_NAMES[Math.floor(r() * DEMO_NAMES.length)],
      where: r() < 0.9 ? 'onsite' : 'remote', kind: lead ? 'lead' : 'solo',
      track: r() < 0.4 ? 'research' : r() < 0.7 ? 'commerce' : 'any', challenges: r() < 0.4 ? some(S.settings.challenges.map((c) => c.id), 1) : [],
      bring: some(ROLES, r() < 0.6 ? 1 : 2), need: r() < 0.3 ? [] : some(ROLES, r() < 0.6 ? 1 : 2), idea: r() < 0.3 ? 'A demo idea' : '',
      contact: '', teamSize: lead ? 2 + Math.floor(r() * 2) : 1, joinedAt: t + i, lastSeen: t, status: 'waiting', team: null,
    };
    if (r() < 0.6) {
      const marks = 1 + Math.floor(r() * 8);
      p.bingo = { marks, lines: marks >= 3 && r() < 0.35 ? 1 : 0, at: t };
    }
    S.people[p.id] = p;
    byToken.set(p.token, p);
    if (lead) openLeadTeam(p);
    made++;
  }
  S.tally.joined += made;
  bump();
  return made;
}
function demoTick(t) {
  let changed = false;
  for (const p of Object.values(S.people)) {
    if (!p.demo) continue;
    p.lastSeen = t;
    if (p.status !== 'proposed') continue;
    const team = teamOf(p);
    const m = team && team.members.find((x) => x.id === p.id);
    if (!m) continue;
    if (!m.decideAt) {
      m.decideAt = t + 2000 + Math.random() * 12000;
      m.will = Math.random();
    }
    if (t < m.decideAt) continue;
    if (m.will < 0.85) {
      doConfirm(p);
      changed = true;
    } else if (m.will < 0.95) {
      doDecline(p, 'other');
      changed = true;
    }
  }
  return changed;
}
function dropDemo() {
  let n = 0;
  for (const p of Object.values(S.people)) {
    if (!p.demo) continue;
    const team = teamOf(p);
    if (team) {
      if (team.lead === p.id) dissolve(team, 'The rehearsal is over. We are finding you a new team');
      else removeMember(team, p.id);
    }
    byToken.delete(p.token);
    delete S.people[p.id];
    n++;
  }
  repairTeams(now());
  bump();
  return n;
}

// ---------- actions ----------
function openLeadTeam(p) {
  const team = newTeam([], { lead: p.id, extra: p.teamSize - 1, wants: p.need.slice(), formedAt: now() });
  admit(team, p, 'lead');
  return team;
}
function doConfirm(p) {
  const team = teamOf(p);
  if (!team || p.status !== 'proposed') return false;
  admit(team, p, 'round');
  S.tally.confirmed++;
  log('confirm', { team: team.n, ms: now() - (team.members.find((m) => m.id === p.id) || {}).at });
  return true;
}
function doDecline(p, reason) {
  const team = teamOf(p);
  if (!team || p.status !== 'proposed') return false;
  avoidEachOther(p, team);
  removeMember(team, p.id);
  requeue(p, null);
  p.declines = (p.declines || 0) + 1;
  S.tally.declined++;
  const r = REASONS.indexOf(reason) >= 0 ? reason : 'other';
  S.tally.reasons[r] = (S.tally.reasons[r] || 0) + 1;
  log('decline', { team: team.n, reason: r });
  return true;
}
function doLeave(p, again) {
  const team = teamOf(p);
  if (!team || p.status !== 'in') return false;
  if (team.lead === p.id) {
    removeMember(team, p.id);
    dissolve(team, 'That team is no longer looking. We are finding you a new one');
  } else {
    avoidEachOther(p, team);
    removeMember(team, p.id);
  }
  p.team = null;
  p.inAt = null;
  if (again) {
    // a lead who walks away from the team they brought is a solo builder from here on
    if (p.kind === 'lead') {
      p.kind = 'solo';
      p.teamSize = 1;
      p.bring = p.bring.slice(0, 3);
    }
    requeue(p, null);
  } else p.status = 'out';
  S.tally.left++;
  log('leave', { team: team.n, again: !!again });
  return true;
}

// ---------- views ----------
function trackName(t) {
  return t === 'mixed' ? 'Mixed tracks' : t === 'any' ? 'Any track' : S.settings.trackNames[t] || t;
}
function teamTrack(team) {
  return match.trackOf(team.members.map((m) => S.people[m.id]).filter(Boolean));
}
function rolesOf(team) {
  const set = new Set();
  for (const m of team.members) {
    const p = S.people[m.id];
    if (p) for (const r of p.bring) set.add(r);
  }
  return ROLES.filter((r) => set.has(r));
}
function wantsOf(team) {
  if (team.lead) return team.wants || [];
  const have = new Set(rolesOf(team));
  const want = new Set();
  for (const m of team.members) {
    const p = S.people[m.id];
    if (p) for (const r of p.need) if (!have.has(r)) want.add(r);
  }
  return ROLES.filter((r) => want.has(r));
}
function why(me, team) {
  const others = team.members.map((m) => S.people[m.id]).filter((p) => p && p.id !== me.id);
  const out = [];
  if (!others.length) return out;
  for (const r of me.need) {
    const who = others.find((p) => p.bring.indexOf(r) >= 0);
    if (who) {
      out.push(`You wanted ${ROLE_NAMES[r]}. ${who.name} brings it`);
      break;
    }
  }
  for (const p of others) {
    const r = p.need.find((x) => me.bring.indexOf(x) >= 0);
    if (r) {
      out.push(`${p.name} was looking for ${ROLE_NAMES[r]}. That is you`);
      break;
    }
  }
  // the hackathon rule the matcher cannot always keep: say it rather than hide it
  if (!team.lead && !team.members.some((m) => (S.people[m.id] || {}).where === 'onsite')) out.push('Nobody in this team is in the room. One of you has to be on site');
  const tr = teamTrack(team);
  if (tr === 'mixed') out.push('Heads up: people here picked different tracks. Agree on one first');
  else if (tr !== 'any') out.push(`This team is on ${trackName(tr)}`);
  const owners = team.members.map((m) => S.people[m.id]).filter((p) => p && p.idea);
  if (owners.length === 1 && owners[0].id !== me.id) out.push(`${owners[0].name} has an idea to pitch you`);
  else if (owners.length > 1) out.push('More than one idea in this team. Pick one fast');
  return out.slice(0, 3);
}
function teamView(me, team) {
  const mine = team.members.find((m) => m.id === me.id);
  const iAmIn = mine && mine.state === 'in';
  const picks = {};
  const members = team.members.map((m) => {
    const p = S.people[m.id] || {};
    for (const c of p.challenges || []) picks[c] = (picks[c] || 0) + 1;
    const out = { id: m.id, name: p.name, where: p.where, bring: p.bring || [], state: m.state, me: m.id === me.id, lead: team.lead === m.id, idea: p.idea || '' };
    // contact only once both sides said yes
    if (iAmIn && m.state === 'in' && p.contact) out.contact = p.contact;
    return out;
  });
  return {
    id: team.id, n: team.n, track: teamTrack(team), size: headcount(team), extra: team.extra || 0, max: S.settings.max,
    open: !!team.open, spot: team.spot, formed: formed(team), lead: team.lead, wants: wantsOf(team), members, picks,
    why: why(me, team), expiresAt: mine && mine.state === 'proposed' ? mine.expiresAt : null,
  };
}
function counts() {
  const c = { people: 0, waiting: 0, proposed: 0, inTeams: 0, teams: 0, here: 0 };
  const t = now();
  for (const p of Object.values(S.people)) {
    if (p.hidden) continue;
    c.people++;
    if (p.status === 'waiting' && p.kind === 'solo') c.waiting++;
    if (p.status === 'proposed') c.proposed++;
    if (p.status === 'in') c.inTeams++;
    if (present(p, t)) c.here++;
  }
  for (const team of liveTeams()) if (formed(team)) c.teams++;
  return c;
}
function publicSettings() {
  const s = S.settings;
  return {
    title: s.title, where: s.where, max: s.max, trackNames: s.trackNames, challenges: s.challenges, meetHint: s.meetHint,
    roles: ROLES.map((id) => ({ id, name: ROLE_NAMES[id] })), deleteOn: DELETE_ON, bingo: !!s.bingo, bingoSquares: s.bingoSquares,
  };
}
function stateFor(p) {
  const out = { v: S.v, ev: S.ev, now: now(), phase: S.phase, startAt: S.startAt, nextRoundAt: S.phase === 'matching' && S.auto ? S.nextRoundAt : null, settings: publicSettings(), counts: counts() };
  if (!p) return out;
  out.me = {
    id: p.id, name: p.name, where: p.where, kind: p.kind, track: p.track, challenges: p.challenges, bring: p.bring, need: p.need, idea: p.idea,
    contact: p.contact, teamSize: p.teamSize, status: p.status, declines: p.declines || 0, missed: !!p.missed, note: p.note || null, wrap: p.wrap || null,
    bingo: p.bingo ? { marks: p.bingo.marks, lines: p.bingo.lines } : null,
  };
  const team = teamOf(p);
  if (team) out.team = teamView(p, team);
  return out;
}
function openTeamsFor(p) {
  const out = [];
  for (const team of liveTeams()) {
    if (!team.open || !formed(team) || headcount(team) >= S.settings.max) continue;
    if (p && ((p.declinedTeams || []).indexOf(team.id) >= 0 || (team.declined || []).indexOf(p.id) >= 0)) continue;
    out.push({ id: team.id, n: team.n, track: teamTrack(team), size: headcount(team), max: S.settings.max, roles: rolesOf(team), wants: wantsOf(team) });
  }
  return out.sort((a, b) => a.size - b.size || a.n - b.n);
}
function screenState() {
  if (screenCache && now() - screenCache.at < 700) return screenCache.body;
  const supply = {};
  const demand = {};
  const tracks = { research: 0, commerce: 0, any: 0 };
  const slips = [];
  let demo = 0;
  let remote = 0;
  const people = Object.values(S.people).filter((p) => !p.hidden);
  for (const p of people) {
    if (p.demo) demo++;
    if (p.kind === 'complete') continue;
    if (p.where === 'remote') remote++;
    tracks[p.track] = (tracks[p.track] || 0) + 1;
    for (const r of p.bring) supply[r] = (supply[r] || 0) + 1;
    for (const r of p.need) demand[r] = (demand[r] || 0) + 1;
  }
  // the wall: latest needs and offers, never names
  for (const p of people.filter((x) => x.kind !== 'complete').sort((a, b) => b.joinedAt - a.joinedAt).slice(0, 8)) {
    slips.push({ bring: p.bring, need: p.need, track: p.track, team: p.kind === 'lead', at: p.joinedAt });
  }
  const teams = liveTeams().filter(formed).sort((a, b) => (b.formedAt || 0) - (a.formedAt || 0));
  const body = {
    v: S.v, now: now(), phase: S.phase, startAt: S.startAt, nextRoundAt: S.phase === 'matching' && S.auto ? S.nextRoundAt : null,
    title: S.settings.title, where: S.settings.where, counts: counts(), supply, demand, tracks, remote, demo: demo > 0,
    roles: ROLES.map((id) => ({ id, name: ROLE_NAMES[id] })), trackNames: S.settings.trackNames, slips, meetHint: S.settings.meetHint,
    teamsTotal: teams.length,
    teams: teams.slice(0, 15).map((team) => ({
      n: team.n, track: teamTrack(team), size: headcount(team), extra: team.extra || 0, open: team.open && headcount(team) < S.settings.max,
      formedAt: team.formedAt, spot: team.spot, roles: rolesOf(team),
      members: team.members.map((m) => ({ name: S.settings.showNames ? (S.people[m.id] || {}).name : null, state: m.state, bring: (S.people[m.id] || {}).bring || [] })),
    })),
    wrap: wrapNumbers(),
    bingo: bingoNumbers(true),
  };
  screenCache = { at: now(), body };
  return body;
}
// networking bingo: how many play, how many got a line, how many filled the card (counts only, never names)
function bingoNumbers(withDemo) {
  const out = { on: !!S.settings.bingo, players: 0, bingos: 0, full: 0, marks: 0 };
  for (const p of Object.values(S.people)) {
    if (p.hidden || !p.bingo || (p.demo && !withDemo)) continue;
    if (p.bingo.marks > 0) out.players++;
    if (p.bingo.lines > 0) out.bingos++;
    if (p.bingo.marks >= 9) out.full++;
    out.marks += p.bingo.marks;
  }
  return out;
}
function wrapNumbers() {
  const w = { asked: 0, answered: 0, submitted: 0, notSubmitted: 0, without: { yes: 0, no: 0, maybe: 0 } };
  for (const p of Object.values(S.people)) {
    if (p.status !== 'in') continue;
    w.asked++;
    if (!p.wrap) continue;
    w.answered++;
    if (p.wrap.submitted === 'yes') w.submitted++;
    else if (p.wrap.submitted === 'no') w.notSubmitted++;
    if (p.wrap.without) w.without[p.wrap.without] = (w.without[p.wrap.without] || 0) + 1;
  }
  return w;
}
const median = (a) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};
// The numbers the organisers get: counts only, nothing that identifies a person.
function stats() {
  const people = Object.values(S.people).filter((p) => !p.demo && !p.hidden);
  const kinds = { solo: 0, lead: 0, complete: 0 };
  const status = {};
  const tracks = { research: 0, commerce: 0, any: 0 };
  const supply = {};
  const demand = {};
  const toTeam = [];
  let remote = 0;
  let withIdea = 0;
  let withContact = 0;
  let viaAgent = 0;
  for (const p of people) {
    kinds[p.kind]++;
    status[p.status] = (status[p.status] || 0) + 1;
    if (p.kind === 'complete') continue;
    tracks[p.track]++;
    if (p.where === 'remote') remote++;
    if (p.idea) withIdea++;
    if (p.contact) withContact++;
    if (p.agent) viaAgent++;
    for (const r of p.bring) supply[r] = (supply[r] || 0) + 1;
    for (const r of p.need) demand[r] = (demand[r] || 0) + 1;
    if (p.kind === 'solo' && p.status === 'in' && p.inAt) toTeam.push(Math.round((p.inAt - Math.max(p.waitFrom0 || p.joinedAt, S.matchingAt || 0)) / 1000));
  }
  const teams = liveTeams().filter(formed).filter((t) => t.members.some((m) => S.people[m.id] && !S.people[m.id].demo));
  const sizes = {};
  let noOnsite = 0;
  let mixed = 0;
  for (const t of teams) {
    const n = headcount(t);
    sizes[n] = (sizes[n] || 0) + 1;
    if (teamTrack(t) === 'mixed') mixed++;
    if (!t.lead && !t.members.some((m) => (S.people[m.id] || {}).where === 'onsite')) noOnsite++;
  }
  return {
    ev: S.ev, at: new Date().toISOString(), phase: S.phase, matchingAt: S.matchingAt, closedAt: S.closedAt,
    people: people.length, kinds, status, tracks, remote, withIdea, withContact, viaAgent, supply, demand,
    teams: teams.length, teamsFromScratch: teams.filter((t) => !t.lead).length, teamsWithGaps: teams.filter((t) => t.lead).length,
    sizes, mixedTrackTeams: mixed, teamsWithoutOnsite: noOnsite,
    soloInTeams: people.filter((p) => p.kind === 'solo' && p.status === 'in').length,
    soloTotal: kinds.solo, secondsToTeamMedian: median(toTeam), rounds: S.rounds.length, tally: S.tally, wrap: wrapNumbers(), bingo: bingoNumbers(false),
    includesDemo: Object.values(S.people).some((p) => p.demo),
  };
}
function adminState() {
  const t = now();
  return {
    v: S.v, ev: S.ev, now: t, phase: S.phase, startAt: S.startAt, nextRoundAt: S.nextRoundAt, auto: S.auto, settings: S.settings, counts: counts(),
    expires: EXPIRES, rounds: S.rounds.slice(-12), stats: stats(), bingo: bingoNumbers(true),
    people: Object.values(S.people).sort((a, b) => b.joinedAt - a.joinedAt).map((p) => ({
      id: p.id, name: p.name, where: p.where, kind: p.kind, track: p.track, bring: p.bring, need: p.need, idea: p.idea, contact: p.contact ? 'yes' : '',
      status: p.status, team: teamOf(p) ? teamOf(p).n : null, here: present(p, t), demo: !!p.demo, hidden: !!p.hidden, declines: p.declines || 0,
      teamSize: p.teamSize, joinedAt: p.joinedAt,
    })),
    teams: liveTeams().sort((a, b) => a.n - b.n).map((team) => ({
      id: team.id, n: team.n, track: teamTrack(team), size: headcount(team), extra: team.extra || 0, open: !!team.open, formed: formed(team), lead: team.lead,
      spot: team.spot, roles: rolesOf(team), wants: wantsOf(team),
      members: team.members.map((m) => ({ id: m.id, name: (S.people[m.id] || {}).name, state: m.state, bring: (S.people[m.id] || {}).bring, where: (S.people[m.id] || {}).where })),
    })),
  };
}

// ---------- end of life ----------
let purged = false;
function expired() {
  if (now() < EXPIRES) return false;
  if (!purged) {
    purged = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    try {
      fs.writeFileSync(STATS_FILE, JSON.stringify(stats(), null, 1), { mode: 0o600 });
    } catch {}
    for (const f of fs.readdirSync(DATA)) if (/^(state|event-).*\.json(\.tmp)?$/.test(f)) fs.rmSync(path.join(DATA, f), { force: true });
    S = freshState(null);
    reindex();
    console.log(new Date().toISOString(), 'expired: event data deleted, counts kept in stats.json');
  }
  return true;
}

// ---------- the clock ----------
function tick() {
  const t = now();
  if (expired()) return;
  let changed = false;
  if (S.phase === 'checkin' && S.startAt && t >= S.startAt) {
    S.phase = 'matching';
    S.matchingAt = t;
    S.nextRoundAt = t + S.settings.roundEvery * 1000;
    log('phase', { phase: 'matching' });
    runRound('first');
    changed = true;
  }
  if (S.phase === 'matching' || S.phase === 'closed' || S.phase === 'wrap') {
    if (expireProposals(t)) changed = true;
    if (repairTeams(t)) changed = true;
  }
  if (S.phase === 'matching' && S.auto && S.nextRoundAt && t >= S.nextRoundAt) {
    S.nextRoundAt = t + S.settings.roundEvery * 1000;
    runRound('auto');
    changed = true;
  }
  if (demoTick(t)) changed = true;
  if (changed) bump();
}
setInterval(() => {
  try {
    tick();
  } catch (e) {
    console.error(new Date().toISOString(), 'tick failed', e);
  }
}, TICK_MS);

// ---------- http ----------
const STATIC = {
  '/': ['play.html', 'text/html; charset=utf-8'],
  '/screen': ['screen.html', 'text/html; charset=utf-8'],
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/privacy': ['privacy.html', 'text/html; charset=utf-8'],
  '/base.css': ['base.css', 'text/css; charset=utf-8'],
  '/play.css': ['play.css', 'text/css; charset=utf-8'],
  '/screen.css': ['screen.css', 'text/css; charset=utf-8'],
  '/admin.css': ['admin.css', 'text/css; charset=utf-8'],
  '/play.js': ['play.js', 'text/javascript; charset=utf-8'],
  '/screen.js': ['screen.js', 'text/javascript; charset=utf-8'],
  '/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
  '/qr.svg': ['qr.svg', 'image/svg+xml'],
  '/img/generect.svg': ['img/generect.svg', 'image/svg+xml'],
  '/fonts/murs-dark.otf': ['fonts/murs-dark.otf', 'font/otf'],
};
const LONG_CACHE = /^\/(fonts|img)\//;
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; connect-src 'self'; " +
    "script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
function send(res, code, body, type, extra) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...SEC_HEADERS, ...(extra || {}) });
  res.end(buf);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > 8192) {
        // answer first, hang up after: a dropped socket looks like a network fault to the phone
        chunks.length = 0;
        reject(new Error('too large'));
      } else if (n <= 8192) chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}
function isAdmin(k) {
  const a = Buffer.from(String(k || ''));
  const b = Buffer.from(ADMIN_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const hits = new Map(); // ip -> [timestamps of new profiles]
function joinAllowed(ip) {
  const t = now();
  const arr = (hits.get(ip) || []).filter((x) => t - x < 60000);
  arr.push(t);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length <= 600; // a whole venue Wi-Fi can share one address, and the room joins within a few minutes
}
function tokenOf(req) {
  const h = String(req.headers['x-rw-token'] || '');
  if (/^[0-9a-f]{32}$/.test(h)) return h;
  const m = /(?:^|;\s*)rw=([0-9a-f]{32})/.exec(String(req.headers.cookie || ''));
  return m ? m[1] : '';
}
function cookie(token) {
  return `rw=${token}; Path=${BASE || '/'}; Max-Age=1209600; HttpOnly; SameSite=Lax${SECURE ? '; Secure' : ''}`;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ip = fwd.length ? fwd[fwd.length - 1] : String(req.socket.remoteAddress || '');
  if (expired()) return send(res, 410, 'This event has ended and its data was deleted. Thanks for building!', 'text/plain; charset=utf-8');

  if (req.method === 'GET' && STATIC[p]) {
    const [file, type] = STATIC[p];
    return send(res, 200, fs.readFileSync(path.join(PUB, file)), type, LONG_CACHE.test(p) ? { 'Cache-Control': 'public, max-age=86400' } : null);
  }
  if (req.method === 'GET' && p === '/healthz') return send(res, 200, { ok: true, phase: S.phase, people: Object.keys(S.people).length });

  const me = byToken.get(tokenOf(req)) || null;
  // a removed person is shut out of the phone API only. The host page keeps working even when the host's own browser
  // once joined the wall and was removed (26.11.2026: Andrii's host page went blank in the sandbox)
  if (me && me.hidden && !p.startsWith('/api/admin/')) return send(res, 403, { error: 'You were removed by the host' });
  const t = now();

  if (p === '/api/state' && req.method === 'GET') {
    if (me) me.lastSeen = t;
    return send(res, 200, stateFor(me));
  }
  if (p === '/api/screen' && req.method === 'GET') return send(res, 200, screenState());
  if (p === '/api/open-teams' && req.method === 'GET') return send(res, 200, { teams: openTeamsFor(me) });

  if (p === '/api/join' && req.method === 'POST') {
    const b = await readBody(req);
    const r = readProfile(b);
    if (r.error) return send(res, 400, { error: r.error });
    let person = me;
    if (person && (person.status === 'proposed' || person.status === 'in')) {
      // in a team already: only the contact line may change
      person.contact = r.profile.contact;
      person.lastSeen = t;
      bump();
      return send(res, 200, stateFor(person));
    }
    if (!person) {
      if (S.phase === 'wrap') return send(res, 409, { error: 'Matching is over for today' });
      if (!joinAllowed(ip)) return send(res, 429, { error: 'Too many people joining from this network. Try again in a minute' });
      if (Object.keys(S.people).length >= MAX_PEOPLE) return send(res, 429, { error: 'The wall is full' });
      person = { id: rid(5), token: rid(16), joinedAt: t, declines: 0, avoid: [], declinedTeams: [] };
      S.people[person.id] = person;
      byToken.set(person.token, person);
      S.tally.joined++;
      log('join', { kind: r.profile.kind, track: r.profile.track, where: r.profile.where, bring: r.profile.bring.length, need: r.profile.need.length, idea: !!r.profile.idea, agent: r.profile.agent });
    }
    Object.assign(person, r.profile);
    person.lastSeen = t;
    person.team = null;
    person.note = null;
    person.missed = false;
    if (person.kind === 'complete') person.status = 'out';
    else if (person.kind === 'lead') {
      person.status = 'waiting';
      openLeadTeam(person);
    } else {
      person.status = 'waiting';
      person.waitFrom = t;
      if (!person.waitFrom0) person.waitFrom0 = t;
    }
    bump();
    return send(res, 200, { token: person.token, ...stateFor(person) }, null, { 'Set-Cookie': cookie(person.token) });
  }

  if (p.startsWith('/api/') && req.method === 'POST' && !p.startsWith('/api/admin/')) {
    if (!me) return send(res, 401, { error: 'Open the page again and answer the questions first' });
    const b = await readBody(req);
    me.lastSeen = t;
    if (p === '/api/confirm') {
      if (!doConfirm(me)) return send(res, 409, { error: 'That proposal is gone', ...stateFor(me) });
    } else if (p === '/api/decline') {
      if (!doDecline(me, b.reason)) return send(res, 409, { error: 'That proposal is gone', ...stateFor(me) });
      me.waitFrom = t;
    } else if (p === '/api/leave') {
      if (!doLeave(me, b.again !== false)) return send(res, 409, { error: 'You are not in a team', ...stateFor(me) });
    } else if (p === '/api/sorted') {
      // "I found a team myself"
      if (me.status !== 'waiting' && me.status !== 'away') return send(res, 409, { error: 'Nothing to stop', ...stateFor(me) });
      me.status = 'out';
      me.missed = false;
      log('sorted', {});
    } else if (p === '/api/back') {
      if (me.status !== 'away' && me.status !== 'out') return send(res, 409, { error: 'You are already in the pool', ...stateFor(me) });
      if (me.kind !== 'solo' || !me.bring.length) return send(res, 409, { error: 'Answer the questions first', needProfile: true, ...stateFor(me) });
      requeue(me, null);
      me.missed = false;
    } else if (p === '/api/team/open') {
      const team = teamOf(me);
      if (!team || me.status !== 'in') return send(res, 409, { error: 'You are not in a team', ...stateFor(me) });
      team.open = b.open !== false;
    } else if (p === '/api/team/remove') {
      const team = teamOf(me);
      if (!team || team.lead !== me.id) return send(res, 403, { error: 'Only the person who brought the team can do that' });
      const m = team.members.find((x) => x.id === b.id && x.id !== me.id);
      if (!m) return send(res, 404, { error: 'No such teammate' });
      const other = S.people[m.id];
      team.declined = team.declined || [];
      team.declined.push(m.id);
      removeMember(team, m.id);
      if (other) {
        avoidEachOther(other, team);
        other.inAt = null;
        requeue(other, 'That team went another way. We are finding you a new one');
      }
      S.tally.removed++;
      log('removed', { team: team.n });
    } else if (p === '/api/team/join') {
      // self-serve: pick an open team from the list
      if (S.phase !== 'matching' && S.phase !== 'closed') return send(res, 409, { error: 'Teams are not open yet', ...stateFor(me) });
      if (me.kind !== 'solo' || ['waiting', 'away', 'out'].indexOf(me.status) < 0) return send(res, 409, { error: 'You already have a team', ...stateFor(me) });
      if (!me.bring.length) return send(res, 409, { error: 'Answer the questions first', needProfile: true });
      const team = S.teams[String(b.team)];
      if (!team || team.dissolved || !team.open || !formed(team) || headcount(team) >= S.settings.max) return send(res, 409, { error: 'That team just filled up. Pick another', ...stateFor(me) });
      if ((team.declined || []).indexOf(me.id) >= 0) return send(res, 409, { error: 'That team is not available', ...stateFor(me) });
      admit(team, me, 'self');
      S.tally.selfJoin++;
      log('selfjoin', { team: team.n });
    } else if (p === '/api/bingo') {
      // counts only: the names on the card stay on the phone
      const n = (v, max) => Math.min(max, Math.max(0, Math.round(Number(v)) || 0));
      const marks = n(b.marks, 9);
      const lines = Math.min(n(b.lines, 8), marks >= 3 ? 8 : 0);
      me.bingo = { marks, lines, at: t, lineAt: lines ? (me.bingo && me.bingo.lineAt) || t : null };
      log('bingo', { marks, lines });
    } else if (p === '/api/wrap') {
      if (me.status !== 'in') return send(res, 409, { error: 'This is for people who got a team here' });
      me.wrap = {
        submitted: ['yes', 'no'].indexOf(b.submitted) >= 0 ? b.submitted : null,
        without: ['yes', 'no', 'maybe'].indexOf(b.without) >= 0 ? b.without : null,
        at: t,
      };
      log('wrap', { submitted: me.wrap.submitted, without: me.wrap.without });
    } else return send(res, 404, { error: 'not found' });
    bump();
    return send(res, 200, stateFor(me));
  }

  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req.headers['x-admin-key'] || url.searchParams.get('k'))) return send(res, 403, { error: 'forbidden' });
    if (p === '/api/admin/state' && req.method === 'GET') return send(res, 200, adminState());
    if (p === '/api/admin/export' && req.method === 'GET') return send(res, 200, stats());
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
    const b = await readBody(req);
    if (p === '/api/admin/start') {
      // countdown on the screen, then the first round; `at` schedules it for a clock time instead
      const at = Number(b.at);
      const sec = b.sec == null ? S.settings.countdownSec : Math.max(0, Math.min(3600, Number(b.sec) || 0));
      S.phase = 'checkin';
      S.startAt = at > t ? at : t + sec * 1000;
      S.closedAt = null;
      log('phase', { phase: 'countdown' });
    } else if (p === '/api/admin/phase') {
      if (['checkin', 'matching', 'closed', 'wrap'].indexOf(b.phase) < 0) return send(res, 400, { error: 'bad phase' });
      S.phase = b.phase;
      if (b.phase === 'checkin') {
        S.startAt = null;
        S.nextRoundAt = null;
      }
      if (b.phase === 'matching') {
        S.matchingAt = S.matchingAt || t;
        S.startAt = S.startAt || t;
        S.nextRoundAt = t + S.settings.roundEvery * 1000;
      }
      if (b.phase === 'closed') S.closedAt = t;
      log('phase', { phase: b.phase });
    } else if (p === '/api/admin/round') {
      if (S.phase !== 'matching') return send(res, 409, { error: 'Start matching first' });
      const rec = runRound('manual');
      S.nextRoundAt = t + S.settings.roundEvery * 1000;
      bump();
      return send(res, 200, { ok: true, round: rec });
    } else if (p === '/api/admin/auto') {
      S.auto = b.on !== false;
      if (S.auto && S.phase === 'matching') S.nextRoundAt = t + S.settings.roundEvery * 1000;
    } else if (p === '/api/admin/settings') {
      const s = S.settings;
      const squares = Array.isArray(b.bingoSquares) ? b.bingoSquares.map((x) => cleanText(x, 60)).filter(Boolean) : null;
      if (squares && squares.length !== 9) return send(res, 400, { error: 'Bingo needs exactly 9 squares, one per line' });
      if (squares) s.bingoSquares = squares;
      if (b.bingo != null) s.bingo = !!b.bingo;
      if (b.title != null) s.title = cleanText(b.title, 60) || s.title;
      if (b.where != null) s.where = cleanText(b.where, 60);
      if (b.meetHint != null) s.meetHint = cleanText(b.meetHint, 120);
      if (b.target != null) s.target = Math.min(5, Math.max(2, Math.round(Number(b.target)) || 4));
      if (b.max != null) s.max = Math.min(8, Math.max(s.target, Math.round(Number(b.max)) || 5));
      if (s.target > s.max) s.target = s.max;
      if (b.roundEvery != null) s.roundEvery = Math.min(600, Math.max(5, Math.round(Number(b.roundEvery)) || 45));
      if (b.confirmSec != null) s.confirmSec = Math.min(900, Math.max(1, Math.round(Number(b.confirmSec)) || 120));
      if (b.countdownSec != null) s.countdownSec = Math.min(3600, Math.max(0, Math.round(Number(b.countdownSec)) || 0));
      if (b.showNames != null) s.showNames = !!b.showNames;
      if (Array.isArray(b.spots)) s.spots = b.spots.map((x) => cleanText(x, 24)).filter(Boolean).slice(0, 200);
    } else if (p === '/api/admin/hide') {
      const person = S.people[String(b.id)];
      if (!person) return send(res, 404, { error: 'no such person' });
      person.hidden = b.hidden !== false;
      const team = teamOf(person);
      if (person.hidden && team) {
        if (team.lead === person.id) dissolve(team, 'That team is no longer looking. We are finding you a new one');
        else removeMember(team, person.id);
        person.team = null;
        person.status = 'out';
      }
    } else if (p === '/api/admin/move') {
      // put a person into a team by hand, or back into the pool (team: null)
      const person = S.people[String(b.id)];
      if (!person || person.hidden) return send(res, 404, { error: 'no such person' });
      const old = teamOf(person);
      if (old && old.lead === person.id) return send(res, 409, { error: 'This person brought that team. Dissolve the team instead' });
      // check the target before touching anything: a refused move must leave the person where they were
      let team = null;
      if (b.team != null) {
        team = S.teams[String(b.team)] || liveTeams().find((x) => x.n === Number(b.team));
        if (!team || team.dissolved) return send(res, 404, { error: 'no such team' });
        if (team === old) return send(res, 409, { error: 'Already in that team' });
        if (headcount(team) >= S.settings.max) return send(res, 409, { error: 'That team is full' });
      }
      if (old) removeMember(old, person.id);
      if (!team) {
        person.kind = 'solo';
        person.inAt = null;
        requeue(person, 'The host moved you back to the pool');
      } else {
        person.kind = 'solo';
        admit(team, person, 'admin');
      }
    } else if (p === '/api/admin/dissolve') {
      const team = S.teams[String(b.team)];
      if (!team || team.dissolved) return send(res, 404, { error: 'no such team' });
      const lead = team.lead && S.people[team.lead];
      dissolve(team, 'The host dissolved that team. We are finding you a new one');
      if (lead) lead.status = 'out';
    } else if (p === '/api/admin/demo') {
      if (b.drop) return send(res, 200, { ok: true, dropped: dropDemo() });
      return send(res, 200, { ok: true, made: seedDemo(Math.min(400, Math.max(1, Math.round(Number(b.n)) || 40))) });
    } else if (p === '/api/admin/reset') {
      if (b.confirm !== 'RESET') return send(res, 400, { error: 'send {"confirm":"RESET"}' });
      const old = S;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(DATA, `event-${old.ev}-${stamp}.json`), JSON.stringify(old), { mode: 0o600 });
      S = freshState(old);
      reindex();
      log('reset', {});
    } else return send(res, 404, { error: 'not found' });
    bump();
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    const bad = e && (e.message === 'bad json' || e.message === 'too large');
    if (!bad) console.error(new Date().toISOString(), e);
    try {
      if (e && e.message === 'too large') res.on('finish', () => req.destroy());
      send(res, bad ? 400 : 500, { error: bad ? e.message : 'server error' }, null, bad ? { Connection: 'close' } : null);
    } catch {}
  });
});
server.listen(PORT, '127.0.0.1', () => console.log(`request-wall on 127.0.0.1:${PORT}, event ${S.ev}, phase ${S.phase}, ${Object.keys(S.people).length} people`));
function stop() {
  try {
    if (saveTimer) clearTimeout(saveTimer);
    if (!purged) writeState();
  } catch {}
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
