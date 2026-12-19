#!/usr/bin/env bash
# End-to-end group loan test against the local stack:
#   agent creates and submits application, admin starts review + approves,
#   admin prepares + authorises each disbursement. Each step prints its JSON response.
set -euo pipefail
API=${1:-http://localhost:8090/api/v1}

AGENT_COOKIE=$(mktemp); ADMIN_COOKIE=$(mktemp)
trap "rm -f $AGENT_COOKIE $ADMIN_COOKIE" EXIT

login() {
  local cookie=$1 phone=$2
  curl -s -c "$cookie" -X POST "$API/auth/login" -H 'content-type: application/json' \
    -d "{\"identifier\":\"$phone\",\"password\":\"Dummy-Passw0rd-2026\"}" \
    | python -c "
import json, sys
d = json.load(sys.stdin)['data']
if d.get('mfa_required'):
    raise SystemExit('MFA required for ' + '$phone')
print(d['csrf_token'])"
}

api() {
  local cookie=$1 csrf=$2 method=$3 path=$4 body=${5:-}
  local args=(-s -b "$cookie" -X "$method" "$API$path" -H "x-csrf-token: $csrf")
  if [ -n "$body" ]; then args+=(-H 'content-type: application/json' -d "$body"); fi
  curl "${args[@]}"
}

jqp() { python -c "import json,sys; print($1)"; }

echo "=== agent login ==="
AGENT_CSRF=$(login "$AGENT_COOKIE" 9000000002)
echo "ok"

echo
echo "=== look up product + group + members ==="
PROD_ID=$(api "$AGENT_COOKIE" "$AGENT_CSRF" GET "/products?loan_type=group&limit=20" \
  | jqp "next(p['id'] for p in json.load(sys.stdin)['data'] if p['code']=='DUMMY-GROUP')")
GROUP_ID=$(api "$AGENT_COOKIE" "$AGENT_CSRF" GET "/groups?q=DUMMY-GR-0001&limit=5" \
  | jqp "next(g['id'] for g in json.load(sys.stdin)['data'] if g['group_code']=='DUMMY-GR-0001')")
echo "product: $PROD_ID"
echo "group:   $GROUP_ID"

GROUP_DETAIL=$(api "$AGENT_COOKIE" "$AGENT_CSRF" GET "/groups/$GROUP_ID")
echo "$GROUP_DETAIL" | python -c "
import json, sys, os
d = json.load(sys.stdin)['data']
members = [m for m in d.get('members', []) if m.get('active')]
print('active members:', len(members))
for m in members:
    print('  -', m['full_name'], m['customer_id'])
open('/tmp/members.json', 'w').write(json.dumps(members))
"

echo
echo "=== create application (₹30,000 total, each member ₹10,000) ==="
APP=$(api "$AGENT_COOKIE" "$AGENT_CSRF" POST "/applications" \
  "{\"product_id\":\"$PROD_ID\",\"group_id\":\"$GROUP_ID\",\"requested_total\":\"30000.00\",\"tenure_weeks\":10,\"purpose\":\"livelihood\"}")
echo "$APP" | python -m json.tool
APP_ID=$(echo "$APP" | jqp "json.load(sys.stdin)['data']['id']")
APP_VER=1

echo
echo "=== put members with ₹10,000 each ==="
MEMBERS_BODY=$(python -c "
import json
members = json.load(open('/tmp/members.json'))
amt = '10000.00'
print(json.dumps({'members': [{'customer_id': m['customer_id'], 'requested_amount': amt} for m in members]}))
")
echo "body: $MEMBERS_BODY"
api "$AGENT_COOKIE" "$AGENT_CSRF" PUT "/applications/$APP_ID/members" "$MEMBERS_BODY" | python -m json.tool

echo
echo "=== refresh income assessment for each member (repeat-borrower rule, §11.4) ==="
for CUSTOMER_ID in $(python -c "import json; [print(m['customer_id']) for m in json.load(open('/tmp/members.json'))]"); do
  api "$AGENT_COOKIE" "$AGENT_CSRF" POST "/customers/$CUSTOMER_ID/income-assessments" \
    '{"area_type":"urban","family_size":3,"earning_members":2,"dependent_members":1,"customer_monthly_income":"18000.00","household_annual_income":"300000.00","existing_loans":[],"no_existing_loans":true,"existing_monthly_obligations":"0.00"}' >/dev/null
  echo "   · $CUSTOMER_ID"
done

echo
echo "=== app detail (checks) ==="
DETAIL=$(api "$AGENT_COOKIE" "$AGENT_CSRF" GET "/applications/$APP_ID")
echo "$DETAIL" | python -c "
import json, sys
d = json.load(sys.stdin)['data']
print('status:', d.get('status'), 'version:', d.get('version'))
ev = d.get('evaluation', {})
print('errors:', len(ev.get('errors', [])))
for e in ev.get('errors', []):
    print('  -', e.get('field'), '→', e.get('message'))
print('warnings:', [w.get('code') for w in ev.get('warnings', [])])
print('verificationsDone:', ev.get('verificationsDone'))
"
APP_VER=$(echo "$DETAIL" | jqp "json.load(sys.stdin)['data']['version']")

echo
echo "=== submit (version $APP_VER) ==="
SUBMIT=$(api "$AGENT_COOKIE" "$AGENT_CSRF" POST "/applications/$APP_ID/submit" "{\"version\":$APP_VER}")
echo "$SUBMIT" | python -m json.tool
APP_VER=$(echo "$SUBMIT" | jqp "json.load(sys.stdin)['data']['version']")

echo
echo "=== admin login ==="
ADMIN_CSRF=$(login "$ADMIN_COOKIE" 9000000001)
echo "ok"

echo
echo "=== admin pulls application + picks DUMMY-FLAT policy ==="
ADMIN_VIEW=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" GET "/applications/$APP_ID")
echo "$ADMIN_VIEW" | python -c "
import json,sys
d=json.load(sys.stdin)['data']
print('status:',d.get('status'),'version:',d.get('version'))
"
APP_VER=$(echo "$ADMIN_VIEW" | jqp "json.load(sys.stdin)['data']['version']")
POLICY=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" GET "/policies?limit=20" \
  | python -c "
import json, sys
for p in json.load(sys.stdin)['data']:
    if p['code']=='DUMMY-FLAT':
        print(p['id'], p['status']); break
")
POLICY_ID=$(echo "$POLICY" | awk '{print $1}')
POLICY_STATUS=$(echo "$POLICY" | awk '{print $2}')
echo "policy DUMMY-FLAT: $POLICY_ID ($POLICY_STATUS)"

if [ "$POLICY_STATUS" = "draft" ]; then
  echo "   · uploading signed-document and approving policy"
  FIXTURE=/c/Users/Administrator/newwin/apps/api/test/fixtures/card-masked.png
  SIZE=$(stat -c %s "$FIXTURE")
  LINK=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" POST "/files/upload-url" \
    "{\"file_name\":\"policy-approval.png\",\"mime_type\":\"image/png\",\"size_bytes\":$SIZE,\"classification\":\"signed_document\"}")
  FID=$(echo "$LINK" | jqp "json.load(sys.stdin)['data']['file_id']")
  URL=$(echo "$LINK" | jqp "json.load(sys.stdin)['data']['upload_url']")
  curl -s -b "$ADMIN_COOKIE" -X PUT "http://localhost:8090$URL" -H 'content-type: application/octet-stream' -H "x-csrf-token: $ADMIN_CSRF" --data-binary "@$FIXTURE" >/dev/null
  echo "   · waiting for virus-scan to clear"
  for i in 1 2 3 4 5 6 7 8 9 10; do
    STAT=$(docker exec newwin-db-1 psql -tA -U postgres -d newwin -c "SELECT scan_status FROM files WHERE id='$FID'" 2>/dev/null | tr -d '[:space:]')
    if [ "$STAT" = "clean" ]; then break; fi
    sleep 2
  done
  echo "   · file scan_status=$STAT"
  echo "   · reauth (admin password)"
  api "$ADMIN_COOKIE" "$ADMIN_CSRF" POST "/auth/reauth" '{"password":"Dummy-Passw0rd-2026"}' | head -c 200; echo
  api "$ADMIN_COOKIE" "$ADMIN_CSRF" POST "/policies/$POLICY_ID/approve" \
    "{\"approval_document_file_id\":\"$FID\",\"effective_from\":\"2026-12-01\"}" | python -m json.tool
fi

echo
echo "=== start-review ==="
SR=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" POST "/applications/$APP_ID/start-review" "{\"version\":$APP_VER}")
echo "$SR" | python -m json.tool
APP_VER=$(echo "$SR" | jqp "json.load(sys.stdin)['data']['version']")

echo
echo "=== fetch application members to build approve payload ==="
APP_FULL=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" GET "/applications/$APP_ID")
MEMBERS_JSON=$(echo "$APP_FULL" | python -c "
import json, sys
d = json.load(sys.stdin)['data']
ms = [m for m in d.get('members', []) if m.get('member_status') != 'removed']
out = [{'application_member_id': m['application_member_id'], 'decision': 'approved', 'sanctioned_amount': '10000.00'} for m in ms]
print(json.dumps(out))
")
echo "members payload: $MEMBERS_JSON"

echo
echo "=== approve ==="
APPROVE=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" POST "/applications/$APP_ID/approve" \
  "{\"version\":$APP_VER,\"interest_policy_id\":\"$POLICY_ID\",\"tenure_weeks\":10,\"remarks\":\"Test run\",\"members\":$MEMBERS_JSON}")
echo "$APPROVE" | python -m json.tool

echo
echo "=== loans created ==="
LOANS=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" GET "/loans?application_id=$APP_ID&limit=20")
echo "$LOANS" | python -c "
import json, sys
d=json.load(sys.stdin)['data']
print('count:', len(d))
ids=[]
for l in d:
    print('  -', l['loan_no'], 'sanctioned', l['sanctioned_amount'], 'to', l['full_name'], 'status', l['status'])
    ids.append(l['id'])
open('/tmp/loans.json','w').write(json.dumps(ids))
"

echo
echo "=== admin-2 login (second admin to authorise, four-eyes rule) ==="
ADMIN2_COOKIE=$(mktemp)
ADMIN2_CSRF=$(login "$ADMIN2_COOKIE" 9000000004)
echo "ok"

echo
echo "=== upload evidence for the successful result (shared across loans for the test) ==="
FIXTURE=/c/Users/Administrator/newwin/apps/api/test/fixtures/card-masked.png
SIZE=$(stat -c %s "$FIXTURE")
LINK=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" POST "/files/upload-url" \
  "{\"file_name\":\"disbursement-evidence.png\",\"mime_type\":\"image/png\",\"size_bytes\":$SIZE,\"classification\":\"signed_document\"}")
EV_FID=$(echo "$LINK" | jqp "json.load(sys.stdin)['data']['file_id']")
EV_URL=$(echo "$LINK" | jqp "json.load(sys.stdin)['data']['upload_url']")
curl -s -b "$ADMIN_COOKIE" -X PUT "http://localhost:8090$EV_URL" -H 'content-type: application/octet-stream' -H "x-csrf-token: $ADMIN_CSRF" --data-binary "@$FIXTURE" >/dev/null
echo "   · evidence file $EV_FID — waiting for virus-scan"
for i in 1 2 3 4 5 6 7 8 9 10; do
  STAT=$(docker exec newwin-db-1 psql -tA -U postgres -d newwin -c "SELECT scan_status FROM files WHERE id='$EV_FID'" 2>/dev/null | tr -d '[:space:]')
  if [ "$STAT" = "clean" ]; then break; fi; sleep 2
done
echo "   · evidence scan_status=$STAT"

echo
echo "=== prepare + authorise + result each loan ==="
TODAY=$(date -u +%Y-%m-%d)
NOW=$(date -u +%Y-%m-%dT%H:%M:%S+00:00)
NEXT_WEEK=$(date -u -d "+7 days" +%Y-%m-%d)
for LOAN_ID in $(python -c "import json; print(' '.join(json.load(open('/tmp/loans.json'))))"); do
  echo
  echo "--- loan $LOAN_ID ---"
  LOAN_SHORT="${LOAN_ID:0:8}"
  PREP=$(api "$ADMIN_COOKIE" "$ADMIN_CSRF" POST "/disbursements" \
    "{\"loan_id\":\"$LOAN_ID\",\"net_amount\":\"10000.00\",\"deductions\":[],\"payment_method\":\"cash\",\"beneficiary_name\":\"GROUP MEMBER\"}")
  echo "prepare: $(echo "$PREP" | head -c 300)"
  DISB_ID=$(echo "$PREP" | python -c "import json,sys; d=json.load(sys.stdin); print(d.get('data',{}).get('id') or '')")
  [ -z "$DISB_ID" ] && { echo "   (prepare failed; skip)"; continue; }

  AUTH=$(api "$ADMIN2_COOKIE" "$ADMIN2_CSRF" POST "/disbursements/$DISB_ID/authorise" '{"confirm_amount":"10000.00"}')
  echo "authorise: $(echo "$AUTH" | head -c 300)"

  IDEM="idem-$LOAN_SHORT"
  RES=$(curl -s -b "$ADMIN_COOKIE" -X POST "$API/disbursements/$DISB_ID/result" \
    -H "x-csrf-token: $ADMIN_CSRF" -H 'content-type: application/json' -H "idempotency-key: $IDEM" \
    -d "{\"result\":\"successful\",\"transaction_reference\":\"UTR-TEST-$LOAN_SHORT\",\"evidence_file_id\":\"$EV_FID\",\"occurred_at\":\"$NOW\",\"first_due_date\":\"$NEXT_WEEK\"}")
  echo "result: $(echo "$RES" | head -c 300)"
done

rm -f "$ADMIN2_COOKIE"

echo
echo "=== final state ==="
api "$ADMIN_COOKIE" "$ADMIN_CSRF" GET "/loans?application_id=$APP_ID&limit=20" \
  | python -c "
import json,sys
for l in json.load(sys.stdin)['data']:
    print(l['loan_no'], l['status'])
"
