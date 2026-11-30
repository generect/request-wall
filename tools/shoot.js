'use strict';
// Walks the real pages in Chromium against a local server and saves screenshots to shots/.
// Usage: node tools/shoot.js   (starts its own server on a spare port with an empty data folder)
const { chromium, devices } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// RW_URL + RW_KEY point the same walk at a running wall (for example the live one before the event). It ends with
// a clean event and the day's settings, so never run it against a wall that has real people on it.
const REMOTE = process.env.RW_URL ? process.env.RW_URL.replace(/\/+$/, '') : '';
const KEY = REMOTE ? process.env.RW_KEY : 'shoot-key-0123456789abcdef';
const PORT = 19800 + Math.floor(Math.random() * 100);
const BASE = REMOTE || `http://127.0.0.1:${PORT}`;
const OUT = path.join(__dirname, '..', REMOTE ? 'shots-live' : 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];

async function admin(p, body) {
  const r = await fetch(BASE + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Admin-Key': KEY }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}
function watch(page, name) {
  page.on('pageerror', (e) => problems.push(`${name}: page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`${name}: console: ${m.text()}`);
  });
  page.on('requestfailed', (r) => problems.push(`${name}: request failed: ${r.url()}`));
}
// text wider than the screen means a broken layout on a phone
async function overflow(page, name) {
  const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  if (w.sw > w.cw + 1) problems.push(`${name}: page is wider than the screen (${w.sw} > ${w.cw})`);
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-shoot-'));
  const srv = REMOTE ? { kill() {} } : spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, RW_PORT: String(PORT), RW_DATA: data, RW_ADMIN_KEY: KEY, RW_TICK_MS: '200', RW_EXPIRES: '2099-01-01T00:00:00Z' }, stdio: 'inherit',
  });
  if (REMOTE) {
    const s = await admin('/api/admin/state');
    if (!s.people) throw new Error('cannot read the wall: wrong key?');
    if (s.people.some((p) => !p.demo && p.name !== 'Probe')) throw new Error('real people are on this wall, refusing to run');
    await admin('/api/admin/reset', { confirm: 'RESET' });
  }
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(BASE + '/healthz')).ok) break;
    } catch {}
    await sleep(50);
  }
  const browser = await chromium.launch();
  try {
    await admin('/api/admin/settings', { roundEvery: 8, countdownSec: 6 });

    // ----- phone: the questions -----
    for (const [name, vp] of [['p360', { width: 360, height: 640 }], ['p390', { width: 390, height: 844 }]]) {
      const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
      const page = await ctx.newPage();
      watch(page, name);
      await page.goto(BASE + '/');
      await page.waitForSelector('input');
      await page.screenshot({ path: `${OUT}/${name}-1-name.png` });
      await page.getByRole('button', { name: 'Start' }).click();
      await page.waitForSelector('.err');
      await page.fill('input', name === 'p360' ? 'Maximilian-Alexander' : 'Mira');
      await page.getByRole('button', { name: 'Start' }).click();
      await page.waitForSelector('.choice');
      await page.screenshot({ path: `${OUT}/${name}-2-kind.png` });
      await overflow(page, name + ' kind');
      await page.getByRole('button', { name: /I am solo/ }).click();
      await page.waitForSelector('text=Which track?');
      await page.getByRole('button', { name: /Agentic Commerce/ }).click();
      await page.waitForSelector('text=Already eyeing');
      await page.getByRole('button', { name: /Trust Boris/ }).click();
      await page.screenshot({ path: `${OUT}/${name}-3-track.png`, fullPage: true });
      await overflow(page, name + ' track');
      await page.getByRole('button', { name: 'Next' }).click();
      await page.waitForSelector('text=What do you bring?');
      await page.getByRole('button', { name: 'Next' }).click();
      await page.waitForSelector('.err');
      await page.getByRole('button', { name: 'Backend' }).click();
      await page.getByRole('button', { name: 'AI and agents' }).click();
      await page.screenshot({ path: `${OUT}/${name}-4-bring.png`, fullPage: true });
      await overflow(page, name + ' bring');
      await page.getByRole('button', { name: 'Next' }).click();
      await page.waitForSelector('text=Who are you looking for?');
      await page.getByRole('button', { name: 'Design and product' }).click();
      await page.screenshot({ path: `${OUT}/${name}-5-need.png`, fullPage: true });
      await page.getByRole('button', { name: 'Next' }).click();
      await page.waitForSelector('text=Last thing');
      await page.fill('input[aria-label="What you want to build"]', 'An agent that haggles with idealo merchants for you');
      await page.fill('input[aria-label="How teammates reach you"]', '@mira_builds');
      await page.screenshot({ path: `${OUT}/${name}-6-last.png`, fullPage: true });
      await overflow(page, name + ' last');
      await page.getByRole('button', { name: 'Find my team' }).click();
      await page.waitForSelector('text=You are in');
      await page.screenshot({ path: `${OUT}/${name}-7-pool.png`, fullPage: true });
      await overflow(page, name + ' pool');
      if (name === 'p360') {
        await ctx.close();
        continue;
      }

      // ----- the room fills up, the big screen during check in -----
      await admin('/api/admin/demo', { n: 46 });
      const tv = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
      const screen = await tv.newPage();
      watch(screen, 'screen');
      await screen.goto(BASE + '/screen');
      await screen.waitForSelector('.checkin');
      await sleep(700);
      await screen.screenshot({ path: `${OUT}/s1080-1-checkin.png` });
      const small = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const screen2 = await small.newPage();
      watch(screen2, 'screen720');
      await screen2.goto(BASE + '/screen');
      await screen2.waitForSelector('.checkin');
      await sleep(500);
      await screen2.screenshot({ path: `${OUT}/s720-1-checkin.png` });

      // ----- the host starts -----
      const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const host = await desk.newPage();
      watch(host, 'admin');
      await host.goto(BASE + '/admin?k=' + KEY);
      await host.waitForSelector('#acts button');
      await host.screenshot({ path: `${OUT}/a-1-checkin.png`, fullPage: true });
      await host.getByRole('button', { name: 'Start: countdown, then teams' }).click();
      await screen.waitForSelector('.count-in');
      await screen.screenshot({ path: `${OUT}/s1080-2-countdown.png` });
      await page.waitForSelector('text=Teams form in');
      await page.screenshot({ path: `${OUT}/${name}-8-countdown.png`, fullPage: true });

      // ----- the proposal on the phone -----
      await page.waitForSelector('.people', { timeout: 20000 });
      await sleep(300);
      await page.screenshot({ path: `${OUT}/${name}-9-proposal.png`, fullPage: true });
      await overflow(page, name + ' proposal');
      await page.getByRole('button', { name: 'Find me another team' }).click();
      await page.waitForSelector('text=What was off?');
      await page.screenshot({ path: `${OUT}/${name}-10-decline.png`, fullPage: true });
      await page.getByRole('button', { name: 'Keep this team' }).click();
      await page.getByRole('button', { name: 'I am in' }).click();
      await page.waitForSelector('.badge');
      await sleep(3500);
      await page.screenshot({ path: `${OUT}/${name}-11-team.png`, fullPage: true });
      await overflow(page, name + ' team');
      await page.locator('.badge').click();
      await page.waitForSelector('#full');
      await page.screenshot({ path: `${OUT}/${name}-12-number.png` });
      await page.locator('#full').click();
      await page.getByRole('button', { name: 'Leave this team' }).click();
      await page.waitForSelector('text=Leave team');
      await page.screenshot({ path: `${OUT}/${name}-13-leave.png`, fullPage: true });
      await page.getByRole('button', { name: 'Stay' }).click();

      // ----- the big screen while teams form -----
      await sleep(9000);
      await screen.screenshot({ path: `${OUT}/s1080-3-matching.png` });
      await screen2.screenshot({ path: `${OUT}/s720-3-matching.png` });
      await host.screenshot({ path: `${OUT}/a-2-matching.png`, fullPage: true });
      await sleep(12000);
      await screen.screenshot({ path: `${OUT}/s1080-4-matching-later.png` });

      // ----- a late builder browses open teams -----
      const lateCtx = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true });
      const late = await lateCtx.newPage();
      watch(late, 'late');
      await late.goto(BASE + '/');
      await late.fill('input', 'Late Lena');
      await late.getByRole('button', { name: 'Remote' }).click();
      await late.getByRole('button', { name: 'Start' }).click();
      await late.getByRole('button', { name: /I am solo/ }).click();
      await late.getByRole('button', { name: /Either is fine/ }).click();
      await late.getByRole('button', { name: 'Next' }).click();
      await late.getByRole('button', { name: 'Design and product' }).click();
      await late.getByRole('button', { name: 'Next' }).click();
      await late.getByRole('button', { name: /Anyone/ }).click();
      await late.getByRole('button', { name: 'Next' }).click();
      await late.getByRole('button', { name: 'Find my team' }).click();
      await late.waitForSelector('text=Finding your team');
      await late.screenshot({ path: `${OUT}/late-1-finding.png`, fullPage: true });
      await late.getByRole('button', { name: 'Browse open teams' }).click();
      await late.waitForSelector('h1:has-text("Open teams")');
      await sleep(500);
      await late.screenshot({ path: `${OUT}/late-2-browse.png`, fullPage: true });
      await overflow(late, 'browse');

      // ----- a team with gaps, and a complete team -----
      const leadCtx = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true });
      const lead = await leadCtx.newPage();
      watch(lead, 'lead');
      await lead.goto(BASE + '/');
      await lead.fill('input', 'Jonas');
      await lead.getByRole('button', { name: 'Start' }).click();
      await lead.getByRole('button', { name: /team with gaps/ }).click();
      await lead.waitForSelector('text=How many are you now?');
      await lead.getByRole('button', { name: '3', exact: true }).click();
      await lead.screenshot({ path: `${OUT}/lead-1-size.png`, fullPage: true });
      await lead.getByRole('button', { name: 'Next' }).click();
      await lead.getByRole('button', { name: /Research Agents/ }).first().click();
      await lead.getByRole('button', { name: 'Next' }).click();
      await lead.getByRole('button', { name: 'Backend' }).click();
      await lead.getByRole('button', { name: 'Data and ML' }).click();
      await lead.getByRole('button', { name: 'Next' }).click();
      await lead.getByRole('button', { name: 'Frontend' }).click();
      await lead.getByRole('button', { name: 'Next' }).click();
      await lead.getByRole('button', { name: 'Open our team' }).click();
      await lead.waitForSelector('.badge');
      await sleep(11000);
      await lead.screenshot({ path: `${OUT}/lead-2-team.png`, fullPage: true });
      await overflow(lead, 'lead team');

      const fullCtx = await browser.newContext({ viewport: vp, isMobile: true, hasTouch: true });
      const done = await fullCtx.newPage();
      watch(done, 'complete');
      await done.goto(BASE + '/');
      await done.fill('input', 'Sofia');
      await done.getByRole('button', { name: 'Start' }).click();
      await done.getByRole('button', { name: /We are complete/ }).click();
      await done.waitForSelector('text=You are all set');
      await done.screenshot({ path: `${OUT}/complete-1.png`, fullPage: true });

      // ----- closing and the wrap up -----
      await host.getByRole('button', { name: 'Close matching' }).click();
      await sleep(2500);
      await screen.screenshot({ path: `${OUT}/s1080-5-closed.png` });
      await host.getByRole('button', { name: 'Wrap up: ask how it went' }).click();
      await page.waitForSelector('text=Two taps before the demos');
      await page.screenshot({ path: `${OUT}/${name}-14-wrap.png`, fullPage: true });
      await page.getByRole('button', { name: 'Yes' }).first().click();
      await sleep(3000); // a poll lands between the two taps
      await page.getByRole('button', { name: 'No', exact: true }).nth(1).click();
      await page.waitForSelector('text=Thank you');
      await page.screenshot({ path: `${OUT}/${name}-15-wrap-done.png`, fullPage: true });
      await sleep(2500);
      await screen.screenshot({ path: `${OUT}/s1080-6-wrap.png` });
      await host.screenshot({ path: `${OUT}/a-3-wrap.png`, fullPage: true });
      const st = await admin('/api/admin/state');
      console.log('final:', JSON.stringify({ counts: st.counts, tally: st.stats.tally, wrap: st.stats.wrap, teams: st.teams.length }));
      await ctx.close();
    }
  } catch (e) {
    problems.push('script: ' + e.message.split('\n')[0]);
    console.error(e);
  } finally {
    await browser.close();
    if (REMOTE) {
      await admin('/api/admin/settings', { roundEvery: 45, countdownSec: 60, confirmSec: 120 });
      await admin('/api/admin/reset', { confirm: 'RESET' });
      const s = await admin('/api/admin/state');
      console.log('left behind:', JSON.stringify({ phase: s.phase, people: s.people.length, teams: s.teams.length, roundEvery: s.settings.roundEvery, countdownSec: s.settings.countdownSec }));
    }
    srv.kill('SIGTERM');
  }
  console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no problems in the browser');
  process.exit(problems.length ? 1 : 0);
})();
