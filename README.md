# Request Wall: team matching

Builders at a hackathon scan a QR code, answer four questions and get a team of up to five.
Built for the Agentic Hackathon by AI Agents Berlin, 27 November 2026, The Delta Campus.
The host runs it from anywhere. On site it needs a projector and one person who says two sentences.

| What | Where |
|---|---|
| Phone page (the QR code leads here) | https://files.generect.com/wall/ |
| Big screen | https://files.generect.com/wall/screen |
| Host page | https://files.generect.com/wall/admin?k=KEY, the key is in `admin.key` in the data folder (`RW_DATA`) |
| Privacy note | https://files.generect.com/wall/privacy |

## How it works

1. **Check in.** People answer: solo or team, track, what they bring, who they look for. A team with gaps opens itself on the wall. A complete team just says hi.
2. **Start.** The host presses Start. The big screen counts down 60 seconds, then the first round runs.
3. **Rounds, every 45 seconds.** Teams with gaps take the skills they asked for. Everyone else is split into new teams of about four. A person left alone joins the best team with a free place.
4. **Yes or another team.** Each person has two minutes to tap "I am in" or "Find me another team". Two people who said yes make a team. Nobody is proposed twice to people they walked away from.
5. **Find each other.** The phone shows the team number, big and in colour, to hold up. Contacts show only between teammates who both said yes.
6. **Wrap up.** Before the demos the host switches to Wrap up. People who got a team here answer two questions: did you submit, would you have found each other anyway.

Rules the matcher keeps: never more than five, one track per team, someone on site in every team, different skills, one idea per team. When the room cannot give a rule (for example nobody on site is left), the phone says so in "Why this team".

Only phones with the page open get matched. A locked phone waits for the next round.

## The day, step by step

Times are Berlin. The host can sit anywhere.

| When | Host | On site |
|---|---|---|
| The day before | Rehearsal, see below. Then "Start a clean event" | Opens the big screen once on the venue projector |
| 13:30, doors | Checks the host page: phase is Check in, no rehearsal builders | Big screen on the projector. People scan as they come in |
| 14:45 | Presses "Start: countdown, then teams" (or schedules it for 14:45 in advance) | Says the two sentences below |
| 14:46 to 15:00 | Watches Numbers. Moves stragglers by hand if needed | Points people without a team to the QR code |
| 15:00 | Leaves rounds running for latecomers | Build kickoff |
| about 15:30 | "Close matching" when "solo, waiting" stays at zero | |
| 19:30 | "Wrap up: ask how it went" | Mentions the two questions once |
| After | Numbers for the organisers: `GET /wall/api/admin/export` with the key | |

**The two sentences:** "No team yet? Scan the code on the screen and answer four questions. In one minute your phone shows your team and a number: hold it up and find each other."

## Networking bingo (added 26.11.2026, off by default)

While people wait for the start, the phone shows a 3 x 3 card: find a person for each square, talk to them, type their first name. Three in a row is a bingo. The center square says what this person looks for ("Brings Design and product"), so the bingo walks people to their future teammates.

- Host page, Settings: "Networking bingo on the phones" turns it on. The 9 squares are editable there, one per line; `{need}` becomes the skills that person looks for.
- The card shows only before matching starts (check in and the countdown). Once teams form, the phone shows the team.
- The names people type stay on their phone. The server gets counts only: marks and lines per person.
- The big screen shows "Agent bingo on your phone while you wait: N playing, M bingos" during check in. The host page shows bingo players and bingos; the export has `bingo` (real people only).
- Switched on for the event on 27.11.2026. To run without it, untick it in Settings.

## Host page

- **Run the room.** Start with a countdown, start now, run a round now, pause rounds, close, reopen, wrap up. A start can be scheduled for a Berlin clock time.
- **Numbers.** Who is waiting, deciding, in teams. "Phones on the page right now" is the size of the room the matcher sees.
- **Teams.** Dissolve a team: its people go back to the pool.
- **People.** Move a person to a team by number, back to the pool, or remove them from the wall. "Only people without a team" shows who still needs help.
- **Settings.** Team size to aim for (4), most people per team (5), seconds between rounds (45), seconds to answer (120), countdown (60), first names on the big screen, the line under the team number, meeting points.
- **Meeting points.** Type "Table 1, Table 2, ..." and each new team gets the next one on its phone and on the screen. Empty means "hold your phone up".

## Rehearsal

1. Open the host page and the big screen.
2. "Add 40 rehearsal builders". They answer proposals by themselves.
3. Join from your own phone, press Start, watch a full run.
4. "Start a clean event" when done. The screen shows a red "Rehearsal" label while any rehearsal builder is left.

The same walk by script, with screenshots (never while real people are on the wall):

```
RW_URL=https://your.host/wall RW_KEY=$(cat "$RW_DATA/admin.key") node tools/shoot.js
```

## When something goes wrong

| What you see | What to do |
|---|---|
| The host is offline | Rounds run by themselves. Anyone with the host link can press the buttons |
| A phone shows nothing new | Reload the page. The phone keeps its place |
| Someone has no team after three rounds | Host page, People, "To team" with a team number. Or the person taps "Browse open teams" |
| A rude name on the screen | People, "Remove". Or switch first names off in Settings |
| The wall is down | `sudo systemctl restart request-wall`. People and teams come back from disk. If it stays down, the organisers match by hand as they planned |
| Venue Wi-Fi is slow | The page is small (about 130 KB with the font) and works on mobile data |

## Data

- Stored: first name, room or remote, track, skills, the idea line and contact if typed, answers to proposals.
- Teammates see name, skills, idea. Contact only after both said yes. The big screen shows team numbers and skills. First names appear there only if the host turns them on in Settings (the organiser was told names stay inside the team). Ideas and contacts never reach the screen.
- The organisers get counts only (`/api/admin/export`).
- Everything personal deletes itself on 4 December 2026 (`RW_EXPIRES`). `stats.json` and `events.jsonl` stay: counts and timings, no names.
- Nothing goes to Generect CRM or mailing lists.

## Operations

How it ran on 27.11.2026, one small VM behind nginx (files in `deploy/`):

- Live copy: `/srv/request-wall/app`, state in `/srv/request-wall/data` (700).
- Service: `deploy/request-wall.service` (systemd, 127.0.0.1:9296). Logs: `journalctl -u request-wall`.
- nginx: the two `/wall` locations from `deploy/nginx-wall.conf` inside the site's server block.
- Ship a change: `./deploy/deploy.sh` (runs the tests, copies, restarts, keeps the state).
- Remove after the event: delete the two `/wall` locations, `sudo nginx -t && sudo systemctl reload nginx`, `sudo systemctl disable --now request-wall`, remove `/srv/request-wall`.

## Tests and tools

```
node --test test/                 # 33 tests: the matcher and the full API on a real server
node tools/sim.js 200 5 1         # a room of 200 at 5x speed: late answers, refusals, sleeping phones
node tools/shoot.js                                                # the pages in Chromium, screenshots in shots/ (needs Playwright)
RW_URL=... RW_KEY=... node tools/load.js 250 45                    # 250 phones through the public address
```

Measured on 24.11.2026: 200 virtual builders, 76% of solo builders in a team one minute after the start, 95% after five minutes, median 35 seconds. 250 phones through the public address: all requests answered, 99% within 6 ms.

## Not in this version

- People's own agents joining over MCP. The API is plain JSON (`POST api/join`), so an agent can already register its person.

## Fonts

Headings use Murs Gothic Wide Dark by Maksym Kobuzan (`public/fonts/murs-dark.otf`), licensed under the SIL Open Font License 1.1: see `public/fonts/OFL.txt`. The pages fall back to Arial Black without it.
