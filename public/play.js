'use strict';
// Request Wall, the phone. Four questions, then a team. Everything a person typed goes on the page as text
// (textContent), never as markup.
(() => {
  const view = document.getElementById('view');
  const who = document.getElementById('who');
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };
  let tok = store.get('rw-token') || '';
  let st = null; // last state from the server
  let skew = 0; // server clock minus this phone's clock
  let mode = 'auto'; // auto | wizard | browse
  let step = 0;
  let draft = load();
  let busy = false;
  let err = '';
  let sub = null; // an open sheet inside a view: 'decline' | 'leave'
  let full = false; // the team number, full screen
  let openTeams = null;
  let lastKey = '';
  let dead = '';
  let bingoEdit = null; // the bingo square being filled in
  let bingoName = '';

  function load() {
    try {
      const d = JSON.parse(store.get('rw-draft') || 'null');
      if (d && typeof d === 'object') return d;
    } catch {}
    return { name: '', where: 'onsite', kind: '', track: '', challenges: [], bring: [], need: [], anyone: false, idea: '', contact: '', teamSize: 2 };
  }
  const keep = () => store.set('rw-draft', JSON.stringify(draft));

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'on') for (const e of Object.keys(v)) el.addEventListener(e, v[e]);
        else if (k === 'pressed') el.setAttribute('aria-pressed', v ? 'true' : 'false');
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const btn = (text, cls, fn, extra) => h('button', { type: 'button', class: cls, disabled: busy, on: { click: fn }, ...(extra || {}) }, text);

  async function api(method, path, body) {
    const res = await fetch(path, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(tok ? { 'X-RW-Token': tok } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 410) {
      dead = await res.text();
      throw new Error(dead);
    }
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 403 && path === 'api/state') {
      dead = (data && data.error) || 'You were removed by the host';
      throw new Error(dead);
    }
    if (data && data.now) skew = data.now - Date.now();
    if (data && data.phase) st = data.token ? (({ token, ...rest }) => rest)(data) : data;
    if (data && data.token) {
      tok = data.token;
      store.set('rw-token', tok);
    }
    if (!res.ok) {
      const e = new Error((data && data.error) || 'Something went wrong. Try again');
      e.data = data;
      throw e;
    }
    return data;
  }
  async function act(path, body, after) {
    if (busy) return;
    busy = true;
    err = '';
    render(true);
    try {
      await api('POST', path, body);
      if (after) after();
    } catch (e) {
      err = e.message;
      if (e.data && e.data.needProfile) startWizard();
    }
    busy = false;
    render(true);
  }

  const names = () => {
    const s = (st && st.settings) || {};
    const roles = {};
    for (const r of s.roles || []) roles[r.id] = r.name;
    return { roles, tracks: s.trackNames || {} };
  };
  const trackLabel = (t) => (t === 'mixed' ? 'Mixed tracks' : t === 'any' || !t ? 'Any track' : names().tracks[t] || t);
  const clock = (ms) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    // a start scheduled hours ahead reads 16:35:12, not 995:12
    return hh ? hh + ':' + String(mm).padStart(2, '0') + ':' + ss : mm + ':' + ss;
  };
  // a countdown with hours (16:35:08) gets a smaller size on the phone, so it never runs off the screen
  const until = (ts, cls) => {
    const text = clock(ts - (Date.now() + skew));
    return h('span', { class: (cls || 'num') + (text.length > 5 ? ' long' : ''), 'data-until': String(ts) }, text);
  };
  setInterval(() => {
    for (const el of document.querySelectorAll('[data-until]')) {
      const text = clock(Number(el.dataset.until) - (Date.now() + skew));
      el.textContent = text;
      el.classList.toggle('long', text.length > 5);
    }
  }, 500);

  // ---------- the questions ----------
  function startWizard(from) {
    const me = st && st.me;
    if (me && me.bring && me.bring.length) {
      draft = {
        name: me.name, where: me.where, kind: me.kind === 'complete' ? '' : me.kind, track: me.track === 'any' ? 'any' : me.track, challenges: me.challenges.slice(),
        bring: me.bring.slice(), need: me.need.slice(), anyone: !me.need.length, idea: me.idea, contact: me.contact, teamSize: me.teamSize > 1 ? me.teamSize : 2,
      };
    } else if (me && me.name && !draft.name) draft.name = me.name;
    mode = 'wizard';
    step = from == null ? (draft.name ? 1 : 0) : from;
    err = '';
    render(true);
  }
  const lead = () => draft.kind === 'lead';
  // order of screens for this person
  const flow = () => (lead() ? ['name', 'kind', 'size', 'track', 'bring', 'need', 'last'] : ['name', 'kind', 'track', 'bring', 'need', 'last']);
  function go(d) {
    err = '';
    step = Math.max(0, Math.min(flow().length - 1, step + d));
    keep();
    render(true);
    window.scrollTo(0, 0);
  }
  function toggle(list, id, max) {
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    else if (!max || list.length < max) list.push(id);
  }
  function submit() {
    const body = {
      name: draft.name, where: draft.where, kind: draft.kind || 'solo', track: draft.track || 'any', challenges: draft.challenges, bring: draft.bring,
      need: draft.anyone ? [] : draft.need, idea: draft.idea, contact: draft.contact, teamSize: draft.teamSize,
    };
    act('api/join', body, () => {
      mode = 'auto';
      store.del('rw-draft');
    });
  }
  function wizard() {
    const s = (st && st.settings) || {};
    const f = flow();
    const cur = f[Math.min(step, f.length - 1)];
    const out = [];
    if (cur !== 'name') out.push(h('div', { class: 'steps' }, f.slice(1).map((x, i) => h('i', { class: i <= step - 1 ? 'on' : '' }))));
    if (cur === 'name') {
      const input = h('input', { type: 'text', maxlength: '24', autocomplete: 'given-name', autocapitalize: 'words', placeholder: 'First name', value: draft.name, 'aria-label': 'Your first name' });
      input.addEventListener('input', () => { draft.name = input.value; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') next(); });
      const next = () => {
        draft.name = input.value.trim();
        if (!draft.name) { err = 'Tell us your first name'; render(true); return; }
        go(1);
      };
      out.push(
        h('h1', null, 'Find your team'),
        h('p', { class: 'lead' }, `Four quick questions, about a minute. Then you get a team of up to ${s.max || 5}.`),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Your first name'), input),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Where are you today'),
          h('div', { class: 'seg' },
            btn('In the room', '', () => { draft.where = 'onsite'; draft.name = input.value; render(true); }, { pressed: draft.where === 'onsite' }),
            btn('Remote', '', () => { draft.where = 'remote'; draft.name = input.value; render(true); }, { pressed: draft.where === 'remote' }))),
        btn('Start', 'btn red', next),
        h('p', { class: 'note' }, 'Only your teammates see your name, skills and contact. Everything is deleted on ', s.deleteOn || 'the week after the event', '. ', h('a', { href: 'privacy' }, 'Privacy')),
      );
    } else if (cur === 'kind') {
      const set = (k) => () => {
        draft.kind = k;
        if (k === 'complete') {
          act('api/join', { name: draft.name, where: draft.where, kind: 'complete' }, () => { mode = 'auto'; store.del('rw-draft'); });
        } else go(1);
      };
      out.push(
        h('h1', null, 'Solo or with a team?'),
        h('div', { class: 'choice' },
          btn(['I am solo', h('small', null, 'Find me a team')], '', set('solo'), { pressed: draft.kind === 'solo' }),
          btn(['We are a team with gaps', h('small', null, 'We need one or two more people')], '', set('lead'), { pressed: draft.kind === 'lead' }),
          btn(['We are complete', h('small', null, 'Nothing to do here, just say hi')], '', set('complete'), { pressed: draft.kind === 'complete' })),
      );
    } else if (cur === 'size') {
      const max = (s.max || 5) - 1;
      const opts = [];
      for (let n = 2; n <= max; n++) opts.push(btn(String(n), '', () => { draft.teamSize = n; render(true); }, { pressed: draft.teamSize === n }));
      out.push(h('h1', null, 'How many are you now?'), h('p', { class: 'lead' }, 'Count yourself in.'), h('div', { class: 'seg' }, opts), btn('Next', 'btn', () => go(1)));
    } else if (cur === 'track') {
      const tn = s.trackNames || {};
      const pickTrack = (t) => () => {
        draft.track = t;
        draft.challenges = draft.challenges.filter((c) => (s.challenges || []).some((x) => x.id === c && (x.track === 'any' || t === 'any' || x.track === t)));
        render(true);
      };
      out.push(
        h('h1', null, 'Which track?'),
        h('div', { class: 'choice' },
          btn([tn.research || 'Research Agents', h('small', null, 'Agents that search, check and reason over information')], '', pickTrack('research'), { pressed: draft.track === 'research' }),
          btn([tn.commerce || 'Agentic Commerce', h('small', null, 'Agents that find, compare and buy')], '', pickTrack('commerce'), { pressed: draft.track === 'commerce' }),
          btn(['Either is fine', h('small', null, 'Put me where I am needed')], '', pickTrack('any'), { pressed: draft.track === 'any' })),
      );
      if (draft.track) {
        const list = (s.challenges || []).filter((c) => c.track === 'any' || draft.track === 'any' || c.track === draft.track);
        if (list.length) {
          out.push(h('div', { class: 'field' }, h('span', { class: 'label' }, 'Already eyeing a challenge? Optional'),
            h('div', { class: 'chips one' }, list.map((c) => btn([c.name, h('small', null, c.by)], '', () => { toggle(draft.challenges, c.id, 3); render(true); }, { pressed: draft.challenges.indexOf(c.id) >= 0 })))));
        }
        out.push(btn('Next', 'btn', () => go(1)));
      }
    } else if (cur === 'bring') {
      const max = lead() ? 6 : 3;
      out.push(
        h('h1', null, lead() ? 'What does your team cover?' : 'What do you bring?'),
        h('p', { class: 'lead' }, lead() ? 'Everything you already have between you.' : 'Pick up to three.'),
        h('div', { class: 'chips' }, (s.roles || []).map((r) => btn(r.name, '', () => { toggle(draft.bring, r.id, max); render(true); }, { pressed: draft.bring.indexOf(r.id) >= 0 }))),
        btn('Next', 'btn', () => {
          if (!draft.bring.length) { err = 'Pick at least one'; render(true); return; }
          go(1);
        }),
      );
    } else if (cur === 'need') {
      out.push(
        h('h1', null, lead() ? 'Who are you missing?' : 'Who are you looking for?'),
        h('p', { class: 'lead' }, 'The skills you want next to you.'),
        h('div', { class: 'chips' },
          (s.roles || []).map((r) => btn(r.name, '', () => { draft.anyone = false; toggle(draft.need, r.id, 6); render(true); }, { pressed: !draft.anyone && draft.need.indexOf(r.id) >= 0 })),
          btn('Anyone, surprise me', 'wide', () => { draft.anyone = !draft.anyone; if (draft.anyone) draft.need = []; render(true); }, { pressed: draft.anyone })),
        btn('Next', 'btn', () => {
          if (!draft.anyone && !draft.need.length) { err = 'Pick a skill, or tap Anyone'; render(true); return; }
          go(1);
        }),
      );
    } else {
      const idea = h('input', { type: 'text', maxlength: '100', placeholder: 'One line', value: draft.idea, 'aria-label': 'What you want to build' });
      idea.addEventListener('input', () => { draft.idea = idea.value; });
      const contact = h('input', { type: 'text', maxlength: '60', placeholder: 'Telegram, LinkedIn or phone', value: draft.contact, autocapitalize: 'off', 'aria-label': 'How teammates reach you' });
      contact.addEventListener('input', () => { draft.contact = contact.value; });
      out.push(
        h('h1', null, 'Last thing'),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'What do you want to build? Optional'), idea, h('div', { class: 'hint' }, 'Leave it empty if you are happy to join someone else\'s idea.')),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'How can teammates reach you? Optional'), contact, h('div', { class: 'hint' }, 'Only teammates see it, after you both say yes.')),
        btn(lead() ? 'Open our team' : 'Find my team', 'btn red', () => { draft.idea = idea.value; draft.contact = contact.value; submit(); }),
      );
    }
    if (err) out.push(h('p', { class: 'err', role: 'alert' }, err));
    if (cur !== 'name') out.push(btn('Back', 'textlink', () => go(-1)));
    else if (st && st.me) out.push(btn('Cancel', 'textlink', () => { mode = 'auto'; render(true); }));
    return out;
  }

  // ---------- team ----------
  function member(m, team, me) {
    const n = names();
    const rows = [
      h('div', { class: 'row' }, h('span', { class: 'name' }, m.name, m.me ? ' (you)' : ''),
        h('span', { class: 'st' + (m.state === 'in' ? ' in' : '') }, m.state === 'in' ? 'In' : 'Deciding')),
      h('div', { class: 'tags' }, m.bring.map((r) => h('span', { class: 'tag' }, n.roles[r] || r)), m.where === 'remote' ? h('span', { class: 'tag ink' }, 'Remote') : null,
        m.lead ? h('span', { class: 'tag red' }, 'Brought the team') : null),
    ];
    if (m.idea) rows.push(h('div', { class: 'idea' }, 'Wants to build: ', m.idea));
    if (m.contact && !m.me) rows.push(h('div', { class: 'contact' }, m.contact));
    if (team.lead === me.id && !m.me) rows.push(h('div', { class: 'rm' }, btn('Not a fit', 'btn ghost slim', () => act('api/team/remove', { id: m.id }))));
    return h('li', null, rows);
  }
  function teamHead(team) {
    return h('div', { class: 'tags' }, h('span', { class: 'tag ink' }, trackLabel(team.track)), h('span', { class: 'tag' }, `${team.size} of ${team.max}`),
      team.spot ? h('span', { class: 'tag red' }, 'Meet at ', team.spot) : null);
  }
  function people(team, me) {
    const list = team.members.map((m) => member(m, team, me));
    if (team.extra) list.push(h('li', null, h('span', { class: 'more' }, `Plus ${team.extra} teammate${team.extra > 1 ? 's' : ''} already on this team`)));
    return h('ul', { class: 'people' }, list);
  }
  function proposal(team, me) {
    const out = [
      h('span', { class: 'label' }, 'Your team'),
      h('h1', null, 'Team ', team.n),
      teamHead(team),
      people(team, me),
    ];
    if (team.why.length) out.push(h('div', { class: 'why' }, h('span', { class: 'label' }, 'Why this team'), h('ul', null, team.why.map((w) => h('li', null, w)))));
    if (sub === 'decline') {
      const no = (reason) => () => { sub = null; act('api/decline', { reason }); };
      out.push(h('div', { class: 'sheet' }, h('h2', null, 'What was off?'),
        h('div', { class: 'chips one' }, btn('Different track', '', no('track')), btn('I need other skills', '', no('skills')), btn('Different idea', '', no('idea')), btn('Something else', '', no('other'))),
        btn('Keep this team', 'textlink', () => { sub = null; render(true); })));
    } else {
      out.push(btn('I am in', 'btn red', () => act('api/confirm', {})), btn('Find me another team', 'btn ghost', () => { sub = 'decline'; render(true); }));
      if (team.expiresAt) out.push(h('div', { class: 'timer' }, 'Answer in ', until(team.expiresAt)));
    }
    return out;
  }
  function myTeam(team, me) {
    const s = st.settings || {};
    const colour = 'c' + (team.n % 8);
    const ins = team.members.filter((m) => m.state === 'in').length + team.extra;
    const out = [];
    if (full) {
      document.body.append(h('button', { type: 'button', class: 'full ' + colour, id: 'full', on: { click: () => { full = false; render(true); } } },
        h('span', null, h('span', { class: 'label' }, 'Team'), h('span', { class: 'n' }, String(team.n)), h('span', { class: 'tap' }, 'Tap to close'))));
    }
    out.push(h('button', { type: 'button', class: 'badge ' + colour, on: { click: () => { full = true; render(true); } } },
      h('span', { class: 'label' }, team.lead === me.id ? 'Your team is on the wall' : 'You are in'),
      h('span', { class: 'n' }, String(team.n)),
      h('span', { class: 'sub' }, team.spot ? 'Meet at ' + team.spot : ins < 2 ? 'Waiting for the others to confirm' : s.meetHint || ''),
      h('span', { class: 'tap' }, 'Tap for a number to hold up')));
    out.push(teamHead(team), people(team, me));
    const picks = Object.keys(team.picks || {});
    if (picks.length) {
      const by = {};
      for (const c of s.challenges || []) by[c.id] = c.name + ' (' + c.by + ')';
      out.push(h('div', { class: 'why' }, h('span', { class: 'label' }, 'Challenges your team picked'), h('ul', null, picks.sort((a, b) => team.picks[b] - team.picks[a]).map((c) => h('li', null, `${by[c] || c}: ${team.picks[c]}`)))));
    }
    if (team.lead === me.id && team.wants.length) {
      out.push(h('p', { class: 'muted' }, 'Looking for: ', team.wants.map((r) => names().roles[r] || r).join(', '), '. People who fit will show up here.'));
    }
    if (team.size < team.max) {
      out.push(h('div', { class: 'toggle' }, h('div', null, h('b', null, team.open ? 'Open for more people' : 'Closed, team complete'), h('span', null, team.open ? 'We may add a builder who fits' : 'Nobody else will be added')),
        btn(team.open ? 'Close' : 'Open', 'btn ghost slim', () => act('api/team/open', { open: !team.open }))));
    }
    if (st.phase === 'wrap') out.unshift(...wrap(me));
    if (st.phase !== 'wrap') out.push(bingoCard(me));
    if (sub === 'leave') {
      out.push(h('div', { class: 'sheet' }, h('h2', null, 'Leave team ' + team.n + '?'),
        btn('Leave and find me another', 'btn', () => { sub = null; full = false; act('api/leave', { again: true }); }),
        btn('Leave, I am sorted', 'btn ghost', () => { sub = null; full = false; act('api/leave', { again: false }); }),
        btn('Stay', 'textlink', () => { sub = null; render(true); })));
    } else out.push(btn('Leave this team', 'textlink', () => { sub = 'leave'; render(true); }));
    return out;
  }
  const wrapAns = { submitted: null, without: null }; // kept here so a poll between the two taps does not wipe the first
  function wrap(me) {
    const w = me.wrap || {};
    if (w.submitted && w.without) return [h('div', { class: 'card dark' }, h('h2', null, 'Thank you'), h('p', null, 'That is all. Good luck on stage.'))];
    const ans = wrapAns;
    const send = () => act('api/wrap', ans);
    const q = (label, key, opts) => h('div', { class: 'field' }, h('span', { class: 'label' }, label),
      h('div', { class: 'seg' }, opts.map(([v, t]) => btn(t, '', () => { ans[key] = v; if (ans.submitted && ans.without) send(); else render(true); }, { pressed: ans[key] === v }))));
    return [h('div', { class: 'card' }, h('h2', null, 'Two taps before the demos'),
      q('Did your team submit a project?', 'submitted', [['yes', 'Yes'], ['no', 'No']]),
      q('Would you have found this team without the wall?', 'without', [['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']]))];
  }

  // ---------- networking bingo: the names stay on this phone, the server only gets counts ----------
  const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  const bingoKey = () => 'rw-bingo-' + (st && st.ev) + '-' + (st && st.me && st.me.id);
  function bingoMarks() {
    try {
      const m = JSON.parse(store.get(bingoKey()) || '{}');
      return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
    } catch { return {}; }
  }
  const bingoLines = (m) => LINES.filter((l) => l.every((i) => m[i])).length;
  function bingoSave(m) {
    store.set(bingoKey(), JSON.stringify(m));
    bingoEdit = null;
    render(true);
    api('POST', 'api/bingo', { marks: Object.keys(m).length, lines: bingoLines(m) }).then(() => render(false)).catch(() => {});
  }
  function squareText(s, me) {
    if (s.indexOf('{need}') < 0) return s;
    const n = names();
    const need = (me.need || []).map((r) => n.roles[r] || r);
    return need.length ? s.replace('{need}', need.slice(0, 2).join(' or ')) : 'Could join your team';
  }
  function bingoCard(me) {
    const s = st.settings || {};
    // 27.11 14:40: bingo stays on after the start too (people scan at 14:45), only the wrap-up hides it
    if (!s.bingo || st.phase === 'wrap' || !Array.isArray(s.bingoSquares) || s.bingoSquares.length !== 9) return null;
    const m = bingoMarks();
    const marks = Object.keys(m).length;
    const lines = bingoLines(m);
    const out = [h('h2', null, lines ? (marks === 9 ? 'Full card!' : 'Bingo!') : 'Agent bingo'),
      h('p', { class: 'muted' }, lines ? (marks === 9 ? 'You met the room. Teams form soon.' : 'Keep going for a full card while you wait.')
        : 'While you wait: find a person for each square, talk to them, add their first name. Three in a row is a bingo.')];
    out.push(h('div', { class: 'bingo' }, s.bingoSquares.map((q, i) => h('button', {
      type: 'button', class: 'sq' + (m[i] ? ' on' : '') + (bingoEdit === i ? ' edit' : ''), pressed: !!m[i],
      on: { click: () => { bingoEdit = bingoEdit === i ? null : i; bingoName = m[i] || ''; render(true); } },
    }, h('span', { class: 'q' }, squareText(q, me)), m[i] ? h('span', { class: 'who' }, m[i]) : null))));
    if (bingoEdit != null) {
      const i = bingoEdit;
      const save = () => {
        const v = bingoName.replace(/\s+/g, ' ').trim().slice(0, 24);
        const next = { ...m };
        if (v) next[i] = v; else delete next[i];
        bingoSave(next);
      };
      out.push(h('div', { class: 'field' }, h('label', { class: 'label', for: 'bingo-name' }, squareText(s.bingoSquares[i], me), ': who?'),
        h('input', { id: 'bingo-name', type: 'text', maxlength: '24', autocomplete: 'off', placeholder: 'Their first name', value: bingoName,
          on: { input: (e) => { bingoName = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') save(); } } }),
        h('div', { class: 'row' }, btn(m[i] ? 'Save' : 'Mark it', 'btn red slim', save),
          m[i] ? btn('Clear', 'btn ghost slim', () => { const next = { ...m }; delete next[i]; bingoSave(next); }) : null,
          btn('Cancel', 'textlink', () => { bingoEdit = null; render(true); }))));
    }
    return h('div', { class: 'card bingo-card' + (lines ? ' won' : '') }, out);
  }

  // ---------- waiting ----------
  function summary(me) {
    const n = names();
    return h('div', { class: 'card' }, h('span', { class: 'label' }, me.name + (me.where === 'remote' ? ', remote' : '')),
      h('div', { class: 'tags' }, h('span', { class: 'tag ink' }, trackLabel(me.track)), me.bring.map((r) => h('span', { class: 'tag' }, n.roles[r] || r))),
      h('p', { class: 'muted' }, 'Looking for: ', me.need.length ? me.need.map((r) => n.roles[r] || r).join(', ') : 'anyone'),
      btn('Change my answers', 'btn ghost slim', () => startWizard(1)));
  }
  function pool(me) {
    const out = [];
    const c = st.counts || {};
    if (me.note) out.push(h('p', { class: 'err' }, me.note));
    if (st.phase === 'checkin') {
      if (st.startAt && st.startAt > Date.now() + skew) {
        out.push(h('h1', null, 'Teams form in'), h('div', { class: 'big' }, until(st.startAt)), h('p', { class: 'lead' }, 'Keep this page open. Your team shows up right here.'));
      } else {
        out.push(h('h1', null, 'You are in'), h('p', { class: 'lead' }, 'Teams form when the host says go. Keep this page open, your team shows up right here.'));
      }
      out.push(h('div', { class: 'count' }, h('span', { class: 'big' }, String(c.waiting || 0)), h('span', null, 'builders looking for a team')));
      out.push(bingoCard(me));
    } else if (st.phase === 'matching') {
      out.push(h('h1', null, h('span', { class: 'pulse' }), 'Finding your team'));
      if (st.nextRoundAt) out.push(h('p', { class: 'lead' }, 'Next round in ', until(st.nextRoundAt), '. Keep this page open.'));
      else out.push(h('p', { class: 'lead' }, 'Keep this page open. Your team shows up right here.'));
      if (me.declines >= 2) out.push(h('p', { class: 'muted' }, 'Hard to please? Pick a team yourself.'));
      out.push(btn('Browse open teams', 'btn ghost', browse));
      out.push(bingoCard(me));
    } else {
      out.push(h('h1', null, 'Matching is closed'), h('p', { class: 'lead' }, 'You can still join a team that has a free place, or find the organisers at the stage.'), btn('Browse open teams', 'btn ghost', browse), bingoCard(me));
    }
    out.push(summary(me));
    out.push(btn('I found a team myself', 'textlink', () => act('api/sorted', {})));
    return out;
  }
  function browse() {
    mode = 'browse';
    openTeams = null;
    render(true);
    api('GET', 'api/open-teams').then((d) => { openTeams = d.teams || []; render(true); }).catch((e) => { err = e.message; openTeams = []; render(true); });
  }
  function browser() {
    const n = names();
    const out = [h('h1', null, 'Open teams')];
    if (!openTeams) out.push(h('p', { class: 'lead' }, 'Loading'));
    else if (!openTeams.length) out.push(h('p', { class: 'lead' }, 'No team has a free place right now. Stay in the pool, the next round is yours.'));
    else {
      out.push(h('p', { class: 'lead' }, 'Teams with a free place. Join one and you are in.'));
      for (const t of openTeams) {
        out.push(h('div', { class: 'openteam' },
          h('div', { class: 'row' }, h('span', { class: 't' }, 'Team ', t.n), st.phase === 'checkin' ? null : btn('Join', 'btn red slim', () => act('api/team/join', { team: t.id }, () => { mode = 'auto'; }))),
          h('div', { class: 'tags' }, h('span', { class: 'tag ink' }, trackLabel(t.track)), h('span', { class: 'tag' }, `${t.size} of ${t.max}`)),
          h('p', { class: 'muted' }, 'Has: ', t.roles.map((r) => n.roles[r] || r).join(', ') || 'not said'),
          t.wants.length ? h('p', { class: 'muted' }, 'Wants: ', t.wants.map((r) => n.roles[r] || r).join(', ')) : null));
      }
    }
    if (err) out.push(h('p', { class: 'err', role: 'alert' }, err));
    out.push(btn('Back', 'textlink', () => { mode = 'auto'; err = ''; render(true); }));
    return out;
  }
  function away(me) {
    return [h('h1', null, 'Still looking?'), h('p', { class: 'lead' }, me.missed ? 'A team was proposed and the time to answer ran out.' : 'You are out of the pool.'),
      btn('Find me a team', 'btn red', () => act('api/back', {})), btn('I am sorted', 'btn ghost', () => act('api/sorted', {}))];
  }
  function out(me) {
    if (me.kind === 'complete') {
      return [h('h1', null, 'You are all set'), h('p', { class: 'lead' }, 'Your team is complete. See you at the build kickoff.'), bingoCard(me),
        btn('We need people after all', 'btn ghost', () => { draft.kind = 'lead'; startWizard(1); }), btn('I need a team myself', 'textlink', () => { draft.kind = 'solo'; startWizard(1); })];
    }
    return [h('h1', null, 'You are sorted'), h('p', { class: 'lead' }, 'You are out of the pool. Good luck with the build.'), btn('Put me back in the pool', 'btn ghost', () => act('api/back', {}))];
  }

  // ---------- render ----------
  function body() {
    if (dead) return [h('h1', null, /removed/.test(dead) ? 'You are out' : 'This event has ended'), h('p', { class: 'lead' }, dead)];
    if (!st) return [h('p', { class: 'lead' }, 'Loading')];
    const me = st.me;
    // a team proposal always wins over a half-typed bingo name
    if (st.phase === 'wrap' || (me && me.status === 'proposed')) bingoEdit = null;
    if (mode === 'wizard' || !me) {
      if (!me && st.phase === 'wrap') return [h('h1', null, 'Matching is over'), h('p', { class: 'lead' }, 'Teams are building. See you at the demos.')];
      mode = 'wizard';
      return wizard();
    }
    if (st.team && me.status === 'proposed') { mode = 'auto'; return proposal(st.team, me); }
    if (st.team && me.status === 'in') { mode = 'auto'; return myTeam(st.team, me); }
    if (mode === 'browse') return browser();
    if (me.status === 'away') return away(me);
    if (me.status === 'out') return out(me);
    return pool(me).concat(err ? [h('p', { class: 'err', role: 'alert' }, err)] : []);
  }
  function render(force) {
    const me = st && st.me;
    const key = JSON.stringify([mode, step, sub, full, busy, err, dead, wrapAns, bingoEdit, st && [st.phase, st.startAt, st.nextRoundAt, st.counts, me, st.team, st.settings && st.settings.bingo], openTeams]);
    if (!force && key === lastKey) return;
    // never rebuild the page under someone's fingers while they type
    if (!force && mode === 'wizard' && document.activeElement && document.activeElement.tagName === 'INPUT') return;
    if (!force && bingoEdit != null && st && st.phase !== 'wrap' && !(me && me.status === 'proposed')) return;
    lastKey = key;
    const old = document.getElementById('full');
    if (old) old.remove();
    if (!(st && st.team && me && me.status === 'in')) full = false;
    who.textContent = st && st.settings ? st.settings.title : '';
    view.replaceChildren(...body().filter(Boolean));
    const bi = document.getElementById('bingo-name');
    if (bi && force) { bi.focus(); try { bi.setSelectionRange(bi.value.length, bi.value.length); } catch {} }
    if ((me && me.status === 'proposed') !== wasProposed) {
      wasProposed = !!(me && me.status === 'proposed');
      if (wasProposed) {
        window.scrollTo(0, 0);
        try { if (navigator.vibrate) navigator.vibrate([120, 80, 120]); } catch {}
      }
    }
  }
  let wasProposed = false;

  async function poll() {
    if (dead) return;
    try {
      await api('GET', 'api/state');
      if (st && !st.me && tok && st.ev && store.get('rw-ev') && store.get('rw-ev') !== String(st.ev)) {
        // the host started a new event: the old token means nothing now
        tok = '';
        store.del('rw-token');
      }
      if (st && st.ev) store.set('rw-ev', String(st.ev));
      if (err === 'offline') err = '';
    } catch (e) {
      if (!dead && !st) err = 'offline';
    }
    render(false);
  }
  let timer = null;
  function loop() {
    clearTimeout(timer);
    if (document.hidden) return;
    poll().then(() => { timer = setTimeout(loop, 2500); });
  }
  document.addEventListener('visibilitychange', loop);
  window.addEventListener('online', loop);
  loop();
})();
