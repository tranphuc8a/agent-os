#!/usr/bin/env bash
# Khởi động Agent OS: chạy 1 lần là đủ (cài, build, chạy, mở trình duyệt). Log hiển thị tại cửa sổ này.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "[agent-os] LỖI: chưa cài Node.js (cần >= 22.13). Tải tại https://nodejs.org"
  read -r -p "Nhấn Enter để đóng..." _; exit 1
fi
if ! node -e "const [a, b] = process.versions.node.split('.').map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)"; then
  echo "[agent-os] LỖI: Node.js $(node -v) quá cũ, cần >= 22.13."
  read -r -p "Nhấn Enter để đóng..." _; exit 1
fi

node scripts/start.mjs "$@"
code=$?
echo "[agent-os] Service đã dừng (mã thoát $code)."
read -r -p "Nhấn Enter để đóng..." _
exit $code
