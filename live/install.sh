#!/bin/bash
# מתקין או מעדכן את קו השיחה החיה בשרת Ubuntu 24.04 ייעודי. מופעל כ-root
set -euo pipefail
cd "$(dirname "$0")"
CONF=/etc/live-line.env
[ -f "$CONF" ] || { echo "חסר $CONF" >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

# בשרתי Oracle יש חומת אש מוכנה של iptables, ו-ufw מתנגש איתה
ORACLE_RULES=/etc/iptables/rules.v4
[ -f "$ORACLE_RULES" ] && FIREWALL=iptables || FIREWALL=ufw

if ! command -v asterisk >/dev/null; then
    apt-get update
    apt-get install -y asterisk iptables curl ca-certificates git unattended-upgrades
fi
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/node-setup.sh
    bash /tmp/node-setup.sh
    apt-get install -y nodejs
fi

IP=$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')
case "$IP" in
    10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.*) IP=$(curl -fsS -m 10 https://api.ipify.org) ;;
esac

id live-line >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin live-line
mkdir -p /opt/live-line
cp gateway.js package.json /opt/live-line/
(cd /opt/live-line && npm install --omit=dev --no-audit --no-fund)

sed "s/@SERVER_IP@/$IP/g" pjsip.conf > /etc/asterisk/pjsip.conf
cp extensions.conf rtp.conf modules.conf /etc/asterisk/
chown asterisk:asterisk /etc/asterisk/{pjsip,extensions,rtp,modules}.conf

cat > /etc/systemd/system/live-line.service <<UNIT
[Unit]
Description=Gemini live phone gateway
After=network-online.target
Wants=network-online.target
[Service]
User=live-line
EnvironmentFile=$CONF
Environment=VERSION=$(git rev-parse --short HEAD 2>/dev/null || echo local)
WorkingDirectory=/opt/live-line
ExecStart=$(command -v node) gateway.js
Restart=always
RestartSec=3
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
UNIT

# עדכון אוטומטי מ-GitHub כל 5 דקות, רק כשאין שיחה פעילה
cat > /usr/local/bin/live-line-update <<'UPDATE'
#!/bin/bash
set -euo pipefail
cd /opt/live-line-src
git fetch -q origin main
[ "$(git rev-parse HEAD:live)" = "$(git rev-parse origin/main:live)" ] && exit 0
curl -fsS -m 5 http://127.0.0.1/ | grep -q '"active": 0' || exit 0
git reset -q --hard origin/main
bash live/install.sh
UPDATE
chmod 755 /usr/local/bin/live-line-update
printf '[Unit]\nDescription=Update live line\n[Service]\nType=oneshot\nExecStart=/usr/local/bin/live-line-update\n' > /etc/systemd/system/live-line-update.service
printf '[Unit]\nDescription=Update live line every 5 minutes\n[Timer]\nOnBootSec=5min\nOnUnitActiveSec=5min\n[Install]\nWantedBy=timers.target\n' > /etc/systemd/system/live-line-update.timer

# רק ימות המשיח יכולה להגיע למרכזייה
YEMOT_NETS="147.236.146.0/23 147.236.156.0/22"
if [ "$FIREWALL" = iptables ]; then
    # מוסיפים בראש הרשימה, לפני החסימה הכללית שכבר קיימת בשרת
    allow() { iptables -C INPUT "$@" 2>/dev/null || iptables -I INPUT 1 "$@"; }
    allow -p tcp --dport 80 -j ACCEPT
    for net in $YEMOT_NETS; do
        allow -s "$net" -p udp --dport 5060 -j ACCEPT
        allow -s "$net" -p udp --dport 10000:10099 -j ACCEPT
    done
    iptables-save > "$ORACLE_RULES"
else
command -v ufw >/dev/null || apt-get install -y ufw
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
for net in $YEMOT_NETS; do
    ufw allow from "$net" to any port 5060 proto udp
    ufw allow from "$net" to any port 10000:10099 proto udp
done
ufw --force enable
fi

systemctl daemon-reload
systemctl enable asterisk live-line live-line-update.timer
systemctl restart live-line asterisk
systemctl start live-line-update.timer
echo "ההתקנה הסתיימה. כתובת השרת: $IP"
