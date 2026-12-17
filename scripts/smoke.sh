#!/usr/bin/env bash
# Smoke test: submit 20 jobs, poll each until done, failed or the 60 s deadline.
# Prints exactly "N/20 done"; exits 1 unless N is 20.
# Uses bash, curl and node (JSON parsing only). Runs on macOS /bin/bash 3.2.
set -u

API=${API:-http://localhost:3000}
TOTAL=20
TIMEOUT=60

HDR=()
if [ -n "${H:-}" ]; then
  HDR=(-H "$H")
fi

json_field() {
  node -e '
    let s = "";
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => {
      try {
        const v = JSON.parse(s)[process.argv[1]];
        process.stdout.write(v == null ? "" : String(v));
      } catch (e) {}
    });
  ' "$1"
}

submit() {
  curl -s --max-time 10 -H 'Content-Type: application/json' ${HDR[@]+"${HDR[@]}"} \
    -d '{"text":"Delivery was fast and the product works great"}' \
    "$API/jobs" | json_field jobId
}

# status ID MAX_TIME
status() {
  curl -s --max-time "$2" ${HDR[@]+"${HDR[@]}"} "$API/jobs/$1" | json_field status
}

IDS=()
i=0
while [ "$i" -lt "$TOTAL" ]; do
  id=$(submit)
  if [ -n "$id" ]; then
    IDS+=("$id")
  fi
  i=$((i + 1))
done

N=0
deadline=$((SECONDS + TIMEOUT))
for id in ${IDS[@]+"${IDS[@]}"}; do
  while :; do
    # Check the deadline before each call; cap curl at min(10, seconds left).
    left=$((deadline - SECONDS))
    if [ "$left" -le 0 ]; then
      break
    fi
    mt=10
    if [ "$left" -lt "$mt" ]; then
      mt=$left
    fi
    s=$(status "$id" "$mt")
    if [ "$s" = "done" ]; then
      N=$((N + 1))
      break
    fi
    if [ "$s" = "failed" ]; then
      break
    fi
    sleep 1
  done
done

echo "$N/$TOTAL done"
[ "$N" -eq "$TOTAL" ] || exit 1
exit 0
