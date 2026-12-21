#!/usr/bin/env bash
# Установка «Соточки» на сервер с systemd (Ubuntu/Debian).
# Запуск от root: sudo bash deploy/install.sh
set -euo pipefail

ROOT="/opt/sotochka"
SERVICE="sotochka"
PORT=3000

echo "==> Пакеты (nodejs, npm, zip)"
apt-get update -qq
apt-get install -y -qq nodejs npm curl >/dev/null

echo "==> Файлы проекта -> $ROOT"
mkdir -p "$ROOT"
cp -r backend frontend "$ROOT/"

chown -R sotochka:sotochka "$ROOT"

echo "==> Пользователь и зависимости"
id -u sotochka >/dev/null 2>&1 || useradd --system --home "$ROOT" --shell /usr/sbin/nologin sotochka
cd "$ROOT/backend"
sudo -u sotochka npm install --omit=dev --silent

echo "==> systemd-сервис"
cp /dev/stdin /etc/systemd/system/$SERVICE.service <<UNIT
[Unit]
Description=Sotochka taxi API (Node.js)
After=network.target

[Service]
Type=simple
User=sotochka
Group=sotochka
WorkingDirectory=$ROOT/backend
ExecStart=/usr/bin/node $ROOT/backend/server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
StandardOutput=journal
StandardError=journal
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable $SERVICE
systemctl restart $SERVICE
sleep 2
systemctl --no-pager --lines 5 status $SERVICE || true

echo "==> Проверка API"
curl -s "http://localhost:$PORT/api/geocode?q=$(python3 -c 'import urllib.parse; print(urllib.parse.quote("автостанция"))')" | head -c 200; echo
echo
echo "Готово. API: http://localhost:$PORT  Логи: journalctl -u $SERVICE -f"
