#!/bin/sh
# Termux launcher:   sh start.sh
cd "$(dirname "$0")" || exit 1
# keep the phone's CPU awake so Android doesn't freeze the server (same as the "Acquire wakelock" button)
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock
node index.mjs
