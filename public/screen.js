'use strict';
// Request Wall, the big screen. Read only: it shows the room, it changes nothing.
(() => {
  const main = document.getElementById('main');
  const $ = (id) => document.getElementById(id);
  const SHORT = { be: 'Backend', fe: 'Frontend', ai: 'AI', data: 'Data', design: 'Design', biz: 'Business' };
  let st = null;
  let skew = 0;
  let lastKey = '';
  let seen = null; // team numbers already shown, to announce new ones
  const feed = []; // ticker lines, newest first

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] != null && attrs[k] !== false) el.setAttribute(k === 'cls' ? 'class' : k, attrs[k] === true ? '' : attrs[k]);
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
  const nowS = () => Date.now() + skew;
  // short names: a team card on the screen is narrow
  const trackLabel = (t) => ({ mixed: 'Mixed tracks', any: 'Any track', research: 'Research', commerce: 'Commerce' }[t] || t);
  const url = () => (location.host + location.pathname.replace(/screen\/?$/, '')).replace(/\/$/, '');

  function bars() {
    const max = Math.max(1, ...st.roles.map((r) => Math.max(st.supply[r.id] || 0, st.demand[r.id] || 0)));
    const bar = (cls, n) => {
      const i = h('i');
      i.style.width = Math.round((n / max) * 100) + '%';
      const b = h('div', { cls: 'b ' + cls }, i, h('span', null, String(n)));
      return b;
    };
    return h('div', null,
      h('div', { cls: 'wallhead' }, h('h3', null, 'The room so far'), h('div', { cls: 'legend' }, h('span', null, h('i', { cls: 'a' }), 'People bring'), h('span', null, h('i', { cls: 'o' }), 'People look for'))),
      h('div', { cls: 'bars' }, st.roles.map((r) => h('div', { cls: 'brow' }, h('span', { cls: 'name' }, r.name), h('div', { cls: 'trk' }, bar('a', st.supply[r.id] || 0), bar('o', st.demand[r.id] || 0))))));
  }
  function checkin() {
    const c = st.counts;
    const counting = st.startAt && st.startAt > nowS();
    return [h('div', { cls: 'checkin' },
      h('div', { cls: 'qr' }, h('img', { src: 'qr.svg', alt: 'QR code to join' }), h('div', { cls: 'url' }, url())),
      h('div', { cls: 'ask' },
        h('h1', null, 'Find your ', h('span', { cls: 'red' }, 'team')),
        h('div', { cls: 'sub' }, counting ? 'Open the page on your phone now. Your team shows up there.' : 'Scan, answer four questions, get a team of up to five.'),
        counting
          ? h('div', { cls: 'counter-row count-in' }, h('span', { cls: 'counter' + (clock(st.startAt - nowS()).length > 5 ? ' long' : ''), 'data-until': String(st.startAt) }, clock(st.startAt - nowS())), h('span', { cls: 'counter-label' }, 'until teams form'))
          : h('div', { cls: 'counter-row' }, h('span', { cls: 'counter' }, String(c.people)), h('span', { cls: 'counter-label' }, 'builders in'),
            h('span', { cls: 'counter' }, String(c.waiting)), h('span', { cls: 'counter-label' }, 'looking for a team')),
        st.bingo && st.bingo.on ? h('div', { cls: 'bingo-line' }, h('b', null, 'Agent bingo'), ' on your phone while you wait: ',
          h('span', { cls: 'num' }, String(st.bingo.players)), ' playing, ', h('span', { cls: 'num' }, String(st.bingo.bingos)), st.bingo.bingos === 1 ? ' bingo' : ' bingos') : null,
        bars()))];
  }
  function teamCard(t) {
    const fresh = t.formedAt && nowS() - t.formedAt < 30000;
    const meta = [h('span', null, trackLabel(t.track) + (t.spot ? ' · ' + t.spot : ''))];
    if (t.open) meta.push(h('span', { cls: 'open' }, 'Open'));
    const rows = t.members.slice(0, 5).map((m) => h('div', { cls: 'who' + (m.state === 'in' ? '' : ' wait') },
      m.name || (m.bring || []).map((r) => SHORT[r] || r).join(', ') || 'Builder', m.name ? h('small', null, (m.bring || []).map((r) => SHORT[r] || r).join(', ')) : null));
    if (t.extra) rows.push(h('div', { cls: 'who wait' }, 'and ' + t.extra + ' more'));
    return h('div', { cls: 'team' + (fresh ? ' new' : '') + (rows.length >= 5 ? ' n5' : '') }, fresh ? h('span', { cls: 'newtag' }, 'New') : null,
      h('div', { cls: 'no c' + (t.n % 8) }, h('small', null, 'Team'), h('b', { cls: t.n > 99 ? 'd3' : null }, String(t.n))), h('div', { cls: 'in' }, h('div', { cls: 'meta' }, meta), rows));
  }
  function matching() {
    const c = st.counts;
    const closed = st.phase === 'closed';
    const kpis = h('div', { cls: 'kpis' },
      h('div', { cls: 'kpi' }, h('div', { cls: 'v' }, String(c.people)), h('div', { cls: 'k' }, 'builders in')),
      h('div', { cls: 'kpi' }, h('div', { cls: 'v' }, String(c.waiting + c.proposed)), h('div', { cls: 'k' }, 'still looking')),
      h('div', { cls: 'kpi okc' }, h('div', { cls: 'v' }, String(st.teamsTotal)), h('div', { cls: 'k' }, 'teams formed')),
      h('div', { cls: 'kpi' }, h('div', { cls: 'v' }, String(c.inTeams)), h('div', { cls: 'k' }, 'people in teams')),
      closed
        ? h('div', { cls: 'kpi ink' }, h('div', { cls: 'v' }, 'Done'), h('div', { cls: 'k' }, 'matching is closed'))
        : h('div', { cls: 'kpi ink' }, h('div', { cls: 'v', 'data-until': st.nextRoundAt ? String(st.nextRoundAt) : null }, st.nextRoundAt ? clock(st.nextRoundAt - nowS()) : 'Paused'), h('div', { cls: 'k' }, 'next round')));
    if (!st.teams.length) {
      return [kpis, h('div', { cls: 'empty' }, h('div', null, h('h1', null, 'Teams are forming'), h('p', null, 'Check your phone. Tap "I am in" to lock your team.')))];
    }
    const show = st.teamsTotal > 15 ? st.teams.slice(0, 14) : st.teams;
    const cards = show.map(teamCard);
    if (st.teamsTotal > 15) cards.push(h('div', { cls: 'team more' }, '+' + (st.teamsTotal - 14) + ' more teams'));
    return [kpis, h('div', { cls: 'teams' }, cards)];
  }
  function wrap() {
    const w = st.wrap;
    return [h('div', { cls: 'checkin' },
      h('div', { cls: 'qr' }, h('img', { src: 'qr.svg', alt: 'QR code' }), h('div', { cls: 'url' }, url())),
      h('div', { cls: 'ask' },
        h('h1', null, 'Got your team ', h('span', { cls: 'red' }, 'here?')),
        h('div', { cls: 'sub' }, 'Open the page again. Two taps: did you ship, and would you have found each other anyway.'),
        h('div', { cls: 'bignums' },
          h('div', { cls: 'bignum' }, h('div', { cls: 'v' }, String(st.teamsTotal)), h('div', { cls: 'k' }, 'teams formed on the wall')),
          h('div', { cls: 'bignum' }, h('div', { cls: 'v' }, String(st.counts.inTeams)), h('div', { cls: 'k' }, 'builders matched')),
          h('div', { cls: 'bignum ok' }, h('div', { cls: 'v' }, String(w.submitted)), h('div', { cls: 'k' }, 'say their team submitted')),
          h('div', { cls: 'bignum red' }, h('div', { cls: 'v' }, String(w.answered) + '/' + String(w.asked)), h('div', { cls: 'k' }, 'answered so far')))))];
  }

  function announce() {
    const ns = st.teams.map((t) => t.n);
    if (seen) {
      for (const t of st.teams.slice().reverse()) {
        if (seen.has(t.n)) continue;
        const names = t.members.map((m) => m.name).filter(Boolean);
        feed.unshift({ b: 'Team ' + t.n, t: names.length ? ' formed: ' + names.slice(0, 4).join(', ') : ' formed' });
      }
    }
    seen = new Set([...(seen || []), ...ns]);
    while (feed.length > 3) feed.pop();
  }
  function render() {
    $('where').textContent = [st.title, st.where].filter(Boolean).join(' · ');
    $('demo').hidden = !st.demo;
    const counting = st.phase === 'checkin' && st.startAt && st.startAt > nowS();
    const label = { checkin: counting ? 'Get ready' : 'Check in', matching: 'Live', closed: 'Closed', wrap: 'Wrap up' }[st.phase];
    $('phase').textContent = label;
    $('phase').className = 'phase' + (st.phase === 'matching' || counting ? ' red' : st.phase === 'closed' ? ' ok' : '');
    $('status').textContent = st.phase === 'matching' ? 'Matching the room' : '';
    $('clock').hidden = true;
    $('foot').hidden = !(st.phase === 'matching' || st.phase === 'closed');
    announce();
    const key = JSON.stringify([st.phase, counting, st.counts, st.supply, st.demand, st.teams, st.teamsTotal, st.wrap, st.bingo, st.nextRoundAt, st.startAt, Math.floor(nowS() / 10000)]);
    if (key === lastKey) return;
    lastKey = key;
    main.replaceChildren(...(st.phase === 'checkin' ? checkin() : st.phase === 'wrap' ? wrap() : matching()));
    $('ticker').replaceChildren(...(feed.length ? feed : [{ b: 'Request Wall', t: ' is matching the room' }]).map((f) => h('span', null, h('span', { cls: 'sep' }, '■'), h('b', null, f.b), f.t)));
  }
  setInterval(() => {
    for (const el of document.querySelectorAll('[data-until]')) {
      const text = clock(Number(el.dataset.until) - nowS());
      el.textContent = text;
      if (el.classList.contains('counter')) el.classList.toggle('long', text.length > 5);
    }
  }, 250);

  let fails = 0;
  async function poll() {
    try {
      const res = await fetch('api/screen', { cache: 'no-store' });
      if (res.status === 410) {
        main.replaceChildren(h('div', { cls: 'empty' }, h('div', null, h('h1', null, 'This event has ended'), h('p', null, 'Thanks for building.'))));
        return;
      }
      st = await res.json();
      skew = st.now - Date.now();
      fails = 0;
      $('lost').hidden = true;
      render();
    } catch {
      fails++;
      if (fails >= 3) $('lost').hidden = false;
    }
    setTimeout(poll, 1500);
  }
  poll();
})();
