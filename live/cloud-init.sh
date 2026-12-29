#!/bin/bash
# להדבקה בשדה Cloud config בעת יצירת השרת. מחליפים רק את המפתח שבין הגרשיים
GEMINI_API_KEY='PASTE_KEY_HERE'

umask 077
echo "GEMINI_API_KEY=$GEMINI_API_KEY" > /etc/live-line.env
umask 022
apt-get update && apt-get install -y git
git clone https://github.com/b0772045591-source/- /opt/live-line-src
bash /opt/live-line-src/live/install.sh > /var/log/live-line-install.log 2>&1
