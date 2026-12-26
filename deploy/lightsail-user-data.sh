#!/bin/bash
set -euxo pipefail
exec > >(tee /var/log/tomato-bootstrap.log) 2>&1

dnf install -y git nodejs24 nginx openssl
node --version
useradd --system --home-dir /opt/tomato --shell /sbin/nologin tomato || true
mkdir -p /opt/tomato /var/lib/tomato
git clone --depth 1 https://github.com/TharunBabu-05/tomato_ai.git /opt/tomato
chown -R tomato:tomato /opt/tomato /var/lib/tomato

printf 'NODE_ENV=production\nPORT=3000\nDATA_DIR=/var/lib/tomato\nENABLE_EVAL_HOOKS=1\nADMIN_TOKEN=%s\n' "$(openssl rand -hex 32)" > /etc/tomato.env
chmod 600 /etc/tomato.env

cat > /etc/systemd/system/tomato.service <<'UNIT'
[Unit]
Description=Tomato AI Platform
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=tomato
WorkingDirectory=/opt/tomato
EnvironmentFile=/etc/tomato.env
ExecStart=/usr/bin/node /opt/tomato/src/start.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=/var/lib/tomato
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now tomato

cat > /etc/nginx/nginx.conf <<'NGINX'
user nginx;
worker_processes auto;
error_log /var/log/nginx/error.log notice;
pid /run/nginx.pid;
events { worker_connections 1024; }
http {
    include /etc/nginx/mime.types;
    access_log /var/log/nginx/access.log;
    server {
        listen 80 default_server;
        server_name _;
        location / {
            proxy_pass http://127.0.0.1:3000;
            proxy_http_version 1.1;
            proxy_set_header Host $host;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_buffering off;
            proxy_read_timeout 300s;
        }
    }
}
NGINX
systemctl enable --now nginx
