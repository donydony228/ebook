#!/usr/bin/env bash
# 部署後檢查。用法：APP_URL=https://… bash .github/smoke.sh
set -euo pipefail

expect() {
  local want=$1 path=$2 got=''
  for _ in 1 2 3 4 5 6; do
    got=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "${APP_URL%/}$path" || true)
    if [[ $got == "$want" ]]; then
      echo "通過 $path $got"
      return
    fi
    sleep "${RETRY_SECONDS:-5}"
  done
  echo "失敗 $path：預期 $want，得到 $got"
  return 1
}

expect 200 /
expect 200 /api/health
# 500 代表 ACCESS_KEY 未設定或過短；200 代表 API 沒有受到保護
expect 401 /api/usage
