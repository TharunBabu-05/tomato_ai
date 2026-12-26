#!/bin/bash
set -euxo pipefail
host='13-235-137-171.sslip.io'

curl -fL --retry 3 'https://caddyserver.com/api/download?os=linux&arch=amd64' -o /usr/local/bin/caddy
chmod 755 /usr/local/bin/caddy
/usr/local/bin/caddy version
useradd --system --home-dir /var/lib/caddy --shell /sbin/nologin caddy || true
mkdir -p /etc/caddy /var/lib/caddy
chown -R caddy:caddy /var/lib/caddy
cat > /etc/caddy/Caddyfile <<CADDY
${host} {
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1
    }
    header {
        X-Content-Type-Options nosniff
        X-Frame-Options DENY
        Referrer-Policy no-referrer
    }
}
CADDY
cat > /etc/systemd/system/caddy.service <<'UNIT'
[Unit]
Description=Caddy HTTPS gateway for Tomato AI
After=network-online.target
Wants=network-online.target
[Service]
User=caddy
Group=caddy
Environment=XDG_DATA_HOME=/var/lib/caddy/data
Environment=XDG_CONFIG_HOME=/var/lib/caddy/config
ExecStart=/usr/local/bin/caddy run --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile
Restart=always
RestartSec=3
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=/var/lib/caddy
[Install]
WantedBy=multi-user.target
UNIT
systemctl stop nginx
systemctl disable nginx
systemctl daemon-reload
systemctl enable --now caddy
systemctl status caddy --no-pager
