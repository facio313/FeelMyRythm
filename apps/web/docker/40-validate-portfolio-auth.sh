#!/bin/sh
set -eu

portfolio-auth-mode check

if [ -f /etc/fmr-web-files ]; then
    cd /usr/share/nginx/html/feelmyrythm
    sha256sum -c /etc/fmr-web-files > /dev/null
fi
