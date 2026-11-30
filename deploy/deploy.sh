#!/usr/bin/env bash
# Ships the tested code from this folder to /srv/request-wall/app and restarts the service.
# The live wall keeps its people and teams: state lives in /srv/request-wall/data and is read back on start.
set -euo pipefail
cd "$(dirname "$0")/.."
APP=/srv/request-wall/app
echo "== tests"
node --test test/ 2>&1 | grep -E "^# (tests|pass|fail)"
node --test test/ >/dev/null 2>&1 || { echo "tests failed, nothing shipped"; exit 1; }
echo "== copy"
sudo -n install -d -o andrii -g andrii -m 755 /srv/request-wall "$APP"
sudo -n install -d -o andrii -g andrii -m 700 /srv/request-wall/data
rsync -a --delete --exclude data --exclude shots --exclude .git --exclude node_modules ./ "$APP/"
echo "== restart"
sudo -n install -m 644 deploy/request-wall.service /etc/systemd/system/request-wall.service
sudo -n systemctl daemon-reload
sudo -n systemctl enable --now request-wall.service >/dev/null 2>&1
sudo -n systemctl restart request-wall.service
for i in $(seq 1 30); do
  if curl -fsS -m 2 http://127.0.0.1:9296/healthz >/dev/null 2>&1; then break; fi
  sleep 0.3
done
curl -fsS -m 3 http://127.0.0.1:9296/healthz; echo
systemctl is-active request-wall.service
