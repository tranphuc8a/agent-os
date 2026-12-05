# Bàn giao P2-C3 (sửa review an ninh process + adapter Claude Code)

Nhánh `phase2/c3-adapter-fixes` (từ `phase2/slice-b`), chưa push. Chi tiết quyết định: ADR 0013 (phần "Bổ sung P2-C3" và "Chấp nhận / nợ").

## Đã làm
- H2/H3: allow-list hai tầng (đường dẫn nhập + realpath), symlink chỉ nhận khi đích trong cây cài chuẩn (`.../claude/versions/<semver>`, `node_modules/@anthropic-ai/claude-code`); đường dẫn chuẩn tắc một khóa; Windows chỉ `X:\`, chặn UNC/thiết bị/dấu phân cách cuối; ghim `dev:ino:size:mtimeNs` (migration 10, NULL = phải probe lại, `RUNTIME_REPROBE_REQUIRED`); spawn bằng realpath.
- H1: stop có `coverage`; Linux quét `/proc` con cháu, tín hiệu riêng cho con cháu tách nhóm, `confirmedDead` chỉ khi hết cả nhóm lẫn con cháu.
- M3: entry đăng ký từ lúc spawn, start hủy được, shutdown song song (hạn 8 s), `process.on("exit")` kill phần còn lại.
- M1/M2/M4/L1/L2/L8: `runFixedCommand` không treo, `parseGenericVersion` 200 ký tự, quét độ sâu JSON + trần dòng 256 KB + nhường event loop, LineSplitter gộp chunk, probe trong mkdtemp, cờ lỗi xác thực theo lượt.
- M5: test cho M03/M15/M21/M30/M37/M38 và con cháu setsid; ba test timing có timeout tường minh.

## Lưu ý khi gộp
- Commit `4529b2a` (migration 9 giữ chỗ) phải bỏ khi gộp C2; giữ migration 9 thật của C2. Migration 10 cần số liên tục.
- `ClaudeSessionRuntime` giờ spawn realpath thay vì link; chưa chạy với `claude` thật (cần demo).

## Chưa làm / nợ
- L3-L7, L9-L11, INFO chỉ ghi tài liệu. Chưa xóa evidence capability cũ khi binary đổi. macOS/Windows không quét con cháu. Windows chưa chạy thật.
- Lát `setImmediate` (nhường event loop) là lớp phòng thủ thêm; chưa có test quan sát được (đột biến bỏ nó còn sống). Check `closing` ngay sau spawn trùng với check sau init nên đột biến bỏ nó tương đương.
