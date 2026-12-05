# 5. Spawn runtime CLI và dừng cây tiến trình

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner, PM (đã có spike)

## Context
Adapter chạy CLI (Claude Code, Gemini) từ backend, không qua shell; phải dừng được cả cây tiến trình trên Linux và Windows (SC-005) và không nhầm "browser ngắt kết nối" với "tiến trình đã dừng". Spike `docs/spikes/2026-12-05-runtime-cli-spike.md` thu thập bằng chứng.

## Decision
We will: dùng `child_process.spawn(file, args, { shell: false })`, stdio pipe (chưa dùng PTY cho P0 vì capability chỉ `start/output/stop`); Linux: `detached: true` + `process.kill(-pgid)` SIGTERM rồi SIGKILL sau thời gian chờ; Windows: `taskkill /PID <pid> /T /F` (hoặc Job Object nếu cần); phân giải executable thật thay vì chạy `.cmd` shim.

## Options considered
1. **spawn không shell + pipe (chọn)**: an toàn, không injection. Cost: phải tự xử lý path/shim Windows.
2. **node-pty**: hỗ trợ tương tác đầy đủ nhưng native addon nặng, không cần cho P0.
3. **spawn với shell**: tiện nhưng nguy cơ injection và hành vi khác nhau giữa OS; loại.

## Consequences
- Positive: ranh giới thực thi hẹp, dễ audit.
- Negative / cost: hành vi Windows chưa kiểm chứng cục bộ (chỉ qua CI).
- Revisit khi: cần terminal tương tác (P1) hoặc spike cho thấy cách trên không dừng được cây tiến trình.

## Evidence
- `docs/spikes/2026-12-05-runtime-cli-spike.md`.
- Linux **đã kiểm chứng** (bằng chứng /proc): `detached:true` + `process.kill(-pid,"SIGTERM")` dừng cả cây trong 13 ms; cây phớt lờ SIGTERM chỉ chết sau SIGKILL nhóm; không dùng nhóm thì tiến trình cháu mồ côi.
- Claude Code headless chạy được qua pipe với `-p --input-format stream-json --output-format stream-json --verbose`, không cần PTY.
- Windows **chưa kiểm chứng** (chỉ tài liệu): kiểm chứng bằng test có điều kiện `process.platform` trên CI.
- Rủi ro mở: tiến trình mồ côi sau khi backend crash (MOD-16 cần pid + thời điểm bắt đầu), hook/MCP của người dùng chạy lẫn trong headless.
