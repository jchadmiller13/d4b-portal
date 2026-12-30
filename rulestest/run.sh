#!/bin/bash
# Tests the database rules on a throwaway emulator. Never touches the live database.
cd "$(dirname "$0")" && cp ../firestore.rules ./firestore.rules && sed -i 's#\.\./firestore.rules#firestore.rules#' firebase.json
npm i --silent --no-audit --no-fund && npx -y firebase-tools@14.11.0 emulators:exec --only firestore --project demo-d4b "node test.mjs" 2>&1 | grep -E "^(ok|FAIL|RESULT)|Error|error" | tail -45
