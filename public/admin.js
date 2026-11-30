'use strict';
// Request Wall, the host page. The key comes in the address (?k=...) and travels in a header from there on.
(() => {
  const $ = (id) => document.getElementById(id);
  const key = new URLSearchParams(location.search).get('k') || '';
  let st = null;
  let skew = 0;
  let formDirty = false;
  const ROLE = { be: 'Backend', fe: 'Frontend', ai: 'AI', data: 'Data', design: 'Design', biz: 'Business' };

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'on') for (const e of Object.keys(v)) el.addEventListener(e, v[e]);
        else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const clock = (ms) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    // a start scheduled hours ahead reads 16:35:12, not 995:12
    return hh ? hh + ':' + String(mm).padStart(2, '0') + ':' + ss : mm + ':' + ss;
  };
  function fail(msg) {
    $('err').textContent = msg;
    $('err').hidden = !msg;
  }
  async function api(method, path, body) {
    const res = await fetch(path, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-Admin-Key': key }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ')');
    return data;
  }
  async function post(path, body) {
    try {
      fail('');
      await api('POST', path, body || {});
      await refresh();
    } catch (e) {
      fail(e.message);
    }
  }
  const b = (text, cls, fn, off) => h('button', { type: 'button', cls: 'b ' + (cls || ''), disabled: off, on: { click: fn } }, text);

  function renderNow() {
    const t = Date.now() + skew;
    const counting = st.phase === 'checkin' && st.startAt && st.startAt > t;
    // replaceChildren(null) would print the word "null": drop the empty slots first
    $('now').replaceChildren(...[
      h('span', { cls: 'on' }, { checkin: counting ? 'Countdown' : 'Check in', matching: 'Matching', closed: 'Closed', wrap: 'Wrap up' }[st.phase]),
      counting ? h('span', null, 'First round in ' + clock(st.startAt - t)) : null,
      st.phase === 'matching' ? h('span', null, st.auto ? 'Next round in ' + clock((st.nextRoundAt || t) - t) : 'Rounds paused') : null,
      h('span', null, st.counts.here + ' phones on the page right now'),
    ].filter(Boolean));
  }
  function renderActs() {
    const p = st.phase;
    $('acts').replaceChildren(
      b(p === 'checkin' ? 'Start: countdown, then teams' : 'Restart with a countdown', p === 'checkin' ? 'go' : '', () => {
        if (p !== 'checkin' && !confirm('Go back to a countdown? Teams stay as they are.')) return;
        post('api/admin/start', {});
      }),
      b('Start now, no countdown', '', () => post('api/admin/start', { sec: 0 }), p !== 'checkin'),
      b('Run a round now', 'pri', () => post('api/admin/round'), p !== 'matching'),
      b(st.auto ? 'Pause rounds' : 'Resume rounds', '', () => post('api/admin/auto', { on: !st.auto }), p !== 'matching'),
      b('Close matching', '', () => post('api/admin/phase', { phase: 'closed' }), p !== 'matching'),
      b('Reopen matching', '', () => post('api/admin/phase', { phase: 'matching' }), p !== 'closed' && p !== 'wrap'),
      b('Wrap up: ask how it went', '', () => post('api/admin/phase', { phase: 'wrap' }), p === 'wrap' || p === 'checkin'),
      b('Back to check in', '', () => { if (confirm('Back to check in? Teams stay, rounds stop.')) post('api/admin/phase', { phase: 'checkin' }); }, p === 'checkin' && !st.startAt),
    );
  }
  function renderNums() {
    const s = st.stats;
    const c = st.counts;
    const cell = (v, k) => h('div', null, h('b', null, String(v)), h('span', null, k));
    $('nums').replaceChildren(
      cell(c.people, 'on the wall'), cell(c.waiting, 'solo, waiting'), cell(c.proposed, 'deciding'), cell(c.inTeams, 'in teams'), cell(c.teams, 'teams'),
      cell(s.kinds.lead, 'teams with gaps'), cell(s.kinds.complete, 'complete teams'), cell(s.remote, 'remote'),
      cell(s.secondsToTeamMedian == null ? 'n/a' : s.secondsToTeamMedian + ' s', 'median time to team'),
      ...(st.bingo && (st.bingo.on || st.bingo.players) ? [cell(st.bingo.players, 'bingo players'), cell(st.bingo.bingos, 'bingos')] : []),
    );
    const tl = s.tally;
    $('funnel').textContent = `Real people only: ${s.people} on the wall, ${s.soloInTeams} of ${s.soloTotal} solo builders in a team, ${s.mixedTrackTeams} teams with mixed tracks, ${s.teamsWithoutOnsite} without anyone on site. ` +
      `Since the last clean event${s.includesDemo ? ', rehearsal builders included' : ''}: proposals ${tl.proposed}, said yes ${tl.confirmed}, asked for another ${tl.declined}, ` +
      `no answer ${tl.timeout}, picked a team themselves ${tl.selfJoin}, left ${tl.left}.`;
  }
  const tags = (list) => (list || []).map((r) => h('span', { cls: 'tag' }, ROLE[r] || r));
  function renderTeams() {
    $('teamcount').textContent = st.teams.length + ' alive';
    const rows = [h('tr', null, ['#', 'Track', 'Size', 'State', 'Members', 'Wants', ''].map((x) => h('th', null, x)))];
    for (const t of st.teams) {
      rows.push(h('tr', null,
        h('td', { cls: 'n' }, String(t.n)),
        h('td', null, t.track),
        h('td', null, t.size + (t.extra ? ' (' + t.extra + ' not on the wall)' : '')),
        h('td', null, h('span', { cls: 'tag ' + (t.formed ? 'ok' : '') }, t.formed ? 'Formed' : 'Forming'), t.open ? h('span', { cls: 'tag red' }, 'Open') : null, t.lead ? h('span', { cls: 'tag' }, 'Brought') : null, t.spot ? h('span', { cls: 'tag' }, t.spot) : null),
        h('td', null, t.members.map((m) => h('div', { cls: m.state === 'in' ? '' : 'wait' }, m.name, m.where === 'remote' ? ' (remote)' : '', ' ', tags(m.bring), m.state === 'in' ? '' : ' deciding'))),
        h('td', null, tags(t.wants)),
        h('td', { cls: 'a' }, b('Dissolve', 's', () => { if (confirm('Dissolve team ' + t.n + '? Its people go back to the pool.')) post('api/admin/dissolve', { team: t.id }); }))));
    }
    $('teams').replaceChildren(...rows);
  }
  function renderPeople() {
    const loose = $('onlyloose').checked;
    const list = st.people.filter((p) => !loose || (!p.team && p.kind !== 'complete' && !p.hidden));
    $('peoplecount').textContent = st.people.length + ' total';
    const rows = [h('tr', null, ['Name', 'Kind', 'Track', 'Brings', 'Looks for', 'Status', 'Team', ''].map((x) => h('th', null, x)))];
    for (const p of list.slice(0, 400)) {
      rows.push(h('tr', null,
        h('td', null, h('b', null, p.name), p.where === 'remote' ? ' (remote) ' : ' ', p.demo ? h('span', { cls: 'tag red' }, 'Rehearsal') : null, p.idea ? h('div', { cls: 'muted' }, p.idea) : null),
        h('td', null, p.kind === 'lead' ? 'team of ' + p.teamSize : p.kind),
        h('td', null, p.track),
        h('td', null, tags(p.bring)),
        h('td', null, p.need.length ? tags(p.need) : 'anyone'),
        h('td', null, h('span', { cls: 'tag ' + (p.status === 'in' ? 'ok' : p.status === 'waiting' ? 'red' : '') }, p.hidden ? 'hidden' : p.status), p.here ? '' : h('span', { cls: 'muted' }, ' page closed'), p.declines ? h('span', { cls: 'muted' }, ' said no ' + p.declines + 'x') : null),
        h('td', { cls: 'n' }, p.team ? String(p.team) : ''),
        h('td', { cls: 'a' },
          b('To team', 's', () => { const n = prompt('Move ' + p.name + ' to team number'); if (n) post('api/admin/move', { id: p.id, team: Number(n) }); }),
          b('To pool', 's', () => post('api/admin/move', { id: p.id, team: null }), !p.team),
          b(p.hidden ? 'Unhide' : 'Remove', 's', () => { if (p.hidden || confirm('Remove ' + p.name + ' from the wall?')) post('api/admin/hide', { id: p.id, hidden: !p.hidden }); }))));
    }
    $('people').replaceChildren(...rows);
  }
  function renderRounds() {
    const rows = [h('tr', null, ['Round', 'When', 'Kind', 'In the pool', 'Joined a team', 'New teams', 'Left over'].map((x) => h('th', null, x)))];
    for (const r of st.rounds.slice().reverse()) {
      rows.push(h('tr', null, [r.n, new Date(r.at).toLocaleTimeString(), r.kind, r.pool, r.joins, r.teams, r.left].map((x) => h('td', null, String(x)))));
    }
    $('rounds').replaceChildren(...rows);
  }
  function fillForm() {
    const f = $('settings');
    const s = st.settings;
    for (const name of ['title', 'where', 'target', 'max', 'roundEvery', 'confirmSec', 'countdownSec', 'meetHint']) f.elements[name].value = s[name];
    f.elements.spots.value = (s.spots || []).join(', ');
    f.elements.showNames.checked = !!s.showNames;
    f.elements.bingo.checked = !!s.bingo;
    f.elements.bingoSquares.value = (s.bingoSquares || []).join('\n');
  }
  function render() {
    $('demo').hidden = !st.people.some((p) => p.demo);
    renderNow();
    renderActs();
    renderNums();
    renderTeams();
    renderPeople();
    renderRounds();
    if (!formDirty) fillForm();
  }
  async function refresh() {
    const d = await api('GET', 'api/admin/state');
    st = d;
    skew = d.now - Date.now();
    render();
  }

  $('settings').addEventListener('input', () => { formDirty = true; $('saved').textContent = ' Not saved yet'; });
  $('settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const body = { title: f.title.value, where: f.where.value, meetHint: f.meetHint.value, showNames: f.showNames.checked, spots: f.spots.value.split(',').map((x) => x.trim()).filter(Boolean),
      bingo: f.bingo.checked, bingoSquares: f.bingoSquares.value.split('\n').map((x) => x.trim()).filter(Boolean) };
    for (const name of ['target', 'max', 'roundEvery', 'confirmSec', 'countdownSec']) body[name] = Number(f[name].value);
    formDirty = false;
    await post('api/admin/settings', body);
    $('saved').textContent = ' Saved';
  });
  $('schedule').addEventListener('click', () => {
    const v = $('at').value;
    if (!v) return;
    // the wall runs on Berlin time, wherever the host sits
    const berlin = new Date(new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' }).replace(' ', 'T') + 'Z');
    const target = new Date(berlin.toISOString().slice(0, 11) + v + ':00Z');
    const delta = target - berlin;
    if (delta <= 0) return fail('That time has passed in Berlin');
    $('atnote').textContent = 'First round in ' + clock(delta);
    post('api/admin/start', { at: Date.now() + skew + delta });
  });
  $('demo40').addEventListener('click', () => post('api/admin/demo', { n: 40 }));
  $('demodrop').addEventListener('click', () => post('api/admin/demo', { drop: true }));
  $('reset').addEventListener('click', () => {
    if (prompt('This empties the wall for everyone. Type RESET to go on') === 'RESET') post('api/admin/reset', { confirm: 'RESET' });
  });
  $('onlyloose').addEventListener('change', () => st && renderPeople());

  setInterval(() => st && renderNow(), 500);
  (async function loop() {
    try {
      // tables are rebuilt on every refresh: skip a beat while a button in them is being pressed
      if (!document.querySelector('td .b:active')) await refresh();
      if ($('err').textContent === 'offline') fail('');
    } catch (e) {
      fail(key ? e.message : 'Open this page with the host key in the address');
    }
    setTimeout(loop, 2000);
  })();
})();
