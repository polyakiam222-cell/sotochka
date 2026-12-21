#!/usr/bin/env bash
# Соточка: установка от нуля на чистый VPS (Ubuntu/Debian).
# Запуск: sudo bash deploy/quickstart.sh sotochka.твой-домен.ru
# Перед запуском: домен должен указывать A-записью на IP этого сервера.
set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then
  echo "Использование: sudo bash deploy/quickstart.sh sotochka.твой-домен.ru"
  exit 1
fi

cd "$(dirname "$0")/.."
echo "==> Проект: $(pwd)"

echo "==> Пакеты: nginx, certbot"
apt-get update -qq
apt-get install -y -qq nginx certbot python3-certbot-nginx >/dev/null

echo "==> Установка «Соточки» (Node, systemd, зависимости)"
bash deploy/install.sh

echo "==> nginx: прокси на порт 3000"
cat > /etc/nginx/sites-available/sotochka <<NGINX
server {
    listen 80;
    server_name ${DOMAIN};
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        client_max_body_size 10m;
    }
}
NGINX
ln -sf /etc/nginx/sites-available/sotochka /etc/nginx/sites-enabled/sotochka
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

echo "==> HTTPS-сертификат (Let's Encrypt)"
if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect -m "admin@${DOMAIN#*.}" 2>/dev/null; then
  echo "Сертификат получен, VK сможет работать по https://${DOMAIN}"
else
  echo "!! Сертификат не получен. Проверь, что домен уже указывает на этот сервер:"
  echo "   dig +short ${DOMAIN}"
  echo "   затем повтори: certbot --nginx -d ${DOMAIN}"
fi

IP=$(curl -s ifconfig.me || echo "?:??:??")
echo
echo "==============================="
echo "Готово! Проверка: http://${DOMAIN}/api/health"
echo "IP сервера: ${IP}"
echo "Логи: journalctl -u sotochka -f"
echo "==============================="
