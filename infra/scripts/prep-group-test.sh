#!/usr/bin/env bash
# One-shot test-data primer: makes DUMMY-CU-0001, DUMMY-CU-0002 and DUMMY-CU-0004 ready for a
# group loan under Group Lotus (DUMMY-GR-0001). Idempotent — run as many times as you want.
#
# Admin signs in, every per-customer step hits the real API so the audit log reflects reality.
#
# Usage: bash infra/scripts/prep-group-test.sh [API_BASE]
#        default API_BASE=http://localhost:8090/api/v1

set -euo pipefail
API=${1:-http://localhost:8090/api/v1}
COOKIE=$(mktemp)
trap "rm -f $COOKIE" EXIT

echo "→ signing in as DUMMY Admin"
CSRF=$(curl -s -c "$COOKIE" -X POST "$API/auth/login" \
  -H 'content-type: application/json' \
  -d '{"identifier":"9000000001","password":"Dummy-Passw0rd-2026"}' \
  | python -c "import json,sys; d=json.load(sys.stdin)['data']; print(d['csrf_token']) if not d.get('mfa_required') else (lambda _: (_ for _ in ()).throw(SystemExit('admin has MFA enabled; disable it first')))(None)")

api() {
  local method=$1; local path=$2; local body=${3:-}
  local args=(-s -b "$COOKIE" -X "$method" "$API$path" -H "x-csrf-token: $CSRF")
  if [ -n "$body" ]; then args+=(-H 'content-type: application/json' -d "$body"); fi
  curl "${args[@]}"
}

# Look up customer UUIDs by code
declare -A CUST
for CODE in DUMMY-CU-0001 DUMMY-CU-0002 DUMMY-CU-0004; do
  ID=$(api GET "/customers?q=$CODE&limit=5" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print(next(c['id'] for c in d if c['customer_code']=='$CODE'))")
  CUST[$CODE]=$ID
  echo "   $CODE → $ID"
done

GROUP_ID=$(api GET "/groups?q=DUMMY-GR-0001&limit=5" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print(next(g['id'] for g in d if g['group_code']=='DUMMY-GR-0001'))")
echo "   DUMMY-GR-0001 → $GROUP_ID"

prep_customer() {
  local CODE=$1
  local ID=${CUST[$CODE]}
  local NAME=$2
  echo
  echo "→ preparing $CODE ($NAME)"
  local PROFILE=$(api GET "/customers/$ID")
  local VERSION=$(echo "$PROFILE" | python -c "import json,sys; print(json.load(sys.stdin)['data']['version'])")
  local HAS_PERSONAL=$(echo "$PROFILE" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print('1' if d.get('marital_status') and d.get('occupation') else '0')")

  if [ "$HAS_PERSONAL" = "0" ]; then
    echo "   · setting marital_status, occupation, father_name"
    api PATCH "/customers/$ID" "{\"version\":$VERSION,\"marital_status\":\"married\",\"occupation\":\"self_employed_services\",\"father_name\":\"DUMMY Father\"}" >/dev/null
    VERSION=$((VERSION+1))
  fi

  local HAS_ADDR=$(echo "$PROFILE" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print('1' if any(a.get('is_current') for a in d.get('addresses',[])) else '0')")
  if [ "$HAS_ADDR" = "0" ]; then
    echo "   · adding present address"
    api PUT "/customers/$ID/address" '{"address_type":"present","door_number":"12","street":"DUMMY Street","area":"DUMMY Area","city":"Coimbatore","state":"Tamil Nadu","pin_code":"641001","residence_years":5,"ownership_status":"self_owned"}' >/dev/null
  fi

  local HAS_CONSENT=$(echo "$PROFILE" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print('1' if any(c['purpose']=='loan_processing' and not c.get('withdrawn_at') for c in d.get('consents',[])) else '0')")
  if [ "$HAS_CONSENT" = "0" ]; then
    echo "   · recording loan_processing consent"
    api POST "/consents" "{\"customer_id\":\"$ID\",\"purpose\":\"loan_processing\",\"notice_version\":\"DUMMY-v1\",\"language\":\"en\",\"method\":\"in_app\"}" >/dev/null
  fi

  local HAS_NOMINEE=$(echo "$PROFILE" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print('1' if any(n.get('is_current') for n in d.get('nominees',[])) else '0')")
  if [ "$HAS_NOMINEE" = "0" ]; then
    echo "   · adding nominee"
    api POST "/customers/$ID/nominees" '{"full_name":"DUMMY Nominee","relationship":"spouse","age":35}' >/dev/null
  fi

  # Always add a fresh income assessment; repeat borrowers need one dated on/after the application's
  # created_at (§11.3, §11.4), so re-run of prep before a new test cycle must bump the timestamp.
  echo "   · adding fresh income assessment"
  api POST "/customers/$ID/income-assessments" '{"area_type":"urban","family_size":3,"earning_members":2,"dependent_members":1,"customer_monthly_income":"18000.00","household_annual_income":"300000.00","existing_loans":[],"no_existing_loans":true,"existing_monthly_obligations":"0.00"}' >/dev/null

  local HAS_PHOTO=$(echo "$PROFILE" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print('1' if d.get('photo_file_id') else '0')")
  if [ "$HAS_PHOTO" = "0" ]; then
    echo "   · uploading photo"
    local FIXTURE=/c/Users/Administrator/newwin/apps/api/test/fixtures/card-masked.png
    local SIZE=$(stat -c %s "$FIXTURE")
    local LINK=$(api POST "/files/upload-url" "{\"file_name\":\"photo.png\",\"mime_type\":\"image/png\",\"size_bytes\":$SIZE,\"classification\":\"photo\"}")
    local FID=$(echo "$LINK" | python -c "import json,sys; print(json.load(sys.stdin)['data']['file_id'])")
    local URL=$(echo "$LINK" | python -c "import json,sys; print(json.load(sys.stdin)['data']['upload_url'])")
    curl -s -b "$COOKIE" -X PUT "$API${URL#/api/v1}" -H 'content-type: application/octet-stream' -H "x-csrf-token: $CSRF" --data-binary "@$FIXTURE" >/dev/null
    PROFILE=$(api GET "/customers/$ID")
    VERSION=$(echo "$PROFILE" | python -c "import json,sys; print(json.load(sys.stdin)['data']['version'])")
    api PATCH "/customers/$ID" "{\"version\":$VERSION,\"photo_file_id\":\"$FID\"}" >/dev/null
  fi

  local HAS_AADHAAR_F=$(echo "$PROFILE" | python -c "import json,sys; d=json.load(sys.stdin)['data']; print('1' if any(doc.get('document_type')=='aadhaar_front' and doc.get('is_current') for doc in d.get('documents',[])) else '0')")
  if [ "$HAS_AADHAAR_F" = "0" ]; then
    echo "   · attaching aadhaar_front + aadhaar_back"
    for TYPE in aadhaar_front aadhaar_back; do
      local FIXTURE=/c/Users/Administrator/newwin/apps/api/test/fixtures/card-masked.png
      local SIZE=$(stat -c %s "$FIXTURE")
      local LINK=$(api POST "/files/upload-url" "{\"file_name\":\"$TYPE.png\",\"mime_type\":\"image/png\",\"size_bytes\":$SIZE,\"classification\":\"identity\"}")
      local FID=$(echo "$LINK" | python -c "import json,sys; print(json.load(sys.stdin)['data']['file_id'])")
      local URL=$(echo "$LINK" | python -c "import json,sys; print(json.load(sys.stdin)['data']['upload_url'])")
      curl -s -b "$COOKIE" -X PUT "$API${URL#/api/v1}" -H 'content-type: application/octet-stream' -H "x-csrf-token: $CSRF" --data-binary "@$FIXTURE" >/dev/null
      api POST "/customers/$ID/documents" "{\"document_type\":\"$TYPE\",\"file_id\":\"$FID\"}" >/dev/null
    done
  fi
}

prep_customer DUMMY-CU-0001 "DUMMY Customer Direct"
prep_customer DUMMY-CU-0002 "DUMMY Customer In Group"
prep_customer DUMMY-CU-0004 "DUMMY Customer Created By A"

echo
echo "→ ensuring group members"
for CODE in DUMMY-CU-0001 DUMMY-CU-0004; do
  ID=${CUST[$CODE]}
  EXISTS=$(docker exec newwin-db-1 psql -tA -U postgres -d newwin -c "SELECT 1 FROM group_members WHERE group_id='$GROUP_ID' AND customer_id='$ID' AND left_on IS NULL" 2>/dev/null || echo "")
  if [ -z "$EXISTS" ]; then
    echo "   · adding $CODE to Group Lotus"
    api POST "/groups/$GROUP_ID/members" "{\"customer_id\":\"$ID\",\"joined_on\":\"2026-12-01\"}" >/dev/null || echo "   (skipped: membership API returned non-zero; member may already exist)"
  else
    echo "   · $CODE already a member"
  fi
done

echo
echo "→ verifying group leader"
LEADER_SET=$(docker exec newwin-db-1 psql -tA -U postgres -d newwin -c "SELECT 1 FROM group_leaders WHERE group_id='$GROUP_ID' AND effective_to IS NULL" 2>/dev/null || echo "")
if [ -z "$LEADER_SET" ]; then
  LEADER_CUST=${CUST[DUMMY-CU-0002]}
  GM_ID=$(docker exec newwin-db-1 psql -tA -U postgres -d newwin -c "SELECT id FROM group_members WHERE group_id='$GROUP_ID' AND customer_id='$LEADER_CUST' AND left_on IS NULL" | tr -d '[:space:]')
  echo "   · electing DUMMY-CU-0002 (gm $GM_ID) as leader"
  api PUT "/groups/$GROUP_ID/leader" "{\"group_member_id\":\"$GM_ID\"}" >/dev/null || echo "   (leader PUT failed; set manually in UI)"
else
  echo "   · leader already set"
fi

echo
echo "DONE — Group Lotus is ready for a group loan test."
echo "Next: sign in as Agent A (9000000002) → Sales → New → Group → DUMMY Group Lotus."
