#!/bin/bash
# Publishes firestore.rules only if the live rules still match main.
cd "$(dirname "$0")/.." ; P=tfd-district-4b; T=$(gcloud auth print-access-token) || exit 1
api(){ curl -s -H "Authorization: Bearer $T" -H "x-goog-user-project: $P" "https://firebaserules.googleapis.com/v1/$1"; }
live(){ R=$(api "projects/$P/releases/cloud.firestore" | python3 -c 'import json,sys;print(json.load(sys.stdin)["rulesetName"])') && api "$R" | python3 -c 'import json,sys;sys.stdout.write(json.load(sys.stdin)["source"]["files"][0]["content"])'; }
live > /tmp/live.rules; git fetch -q origin main; git show origin/main:firestore.rules > /tmp/main.rules
[ -s /tmp/live.rules ] || { echo "STOP could not read the live rules"; exit 1; }
diff -B -Z /tmp/live.rules /tmp/main.rules > /tmp/rules.diff || { echo "STOP live rules differ from main"; head -30 /tmp/rules.diff; exit 1; }
echo "live rules match main; publishing"
npx -y firebase-tools@latest deploy --only firestore:rules --project $P --non-interactive 2>&1 | tail -6
sleep 3; live > /tmp/live2.rules; diff -B -Z /tmp/live2.rules firestore.rules >/dev/null && echo "DONE live rules are the new ones" || echo "CHECK live rules are not the new ones"
