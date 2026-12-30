#!/bin/bash
# Tests the database rules on a throwaway emulator. Never touches the live database.
cd "$(dirname "$0")" && cp ../firestore.rules ./firestore.rules && npm i --silent --no-audit --no-fund
J=/tmp/fs-emulator.jar
[ -s $J ] || curl -fL --max-time 240 -sS -o $J https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.19.8.jar || exit 1
java -jar $J --host 127.0.0.1 --port 8085 >/tmp/fs-emulator.log 2>&1 & P=$!
for i in $(seq 40); do curl -s 127.0.0.1:8085 >/dev/null && break; sleep 1; done
timeout 240 node test.mjs; kill $P
