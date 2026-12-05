# 9. Hỗ trợ cả Gemini CLI và Antigravity CLI làm runtime adapter

- Status: proposed (chuyển accepted khi owner merge PR chứa ADR này)
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
- FR-003 yêu cầu tích hợp Claude Code và Gemini CLI. ADR 0008 giữ capability Gemini ở `unknown` tới khi probe thật.
- Google chuyển người dùng miễn phí từ Gemini CLI sang Antigravity CLI (`agy`) từ 2026-06-18 (nguồn Google, chưa tự xác minh). Tài liệu chính thức của `agy` có chế độ headless: `-p/--print`, `--output-format text|json|stream-json`, `--input-format`, `--model`, `--mode`, `--print-timeout`, `-c/--continue`, `--dangerously-skip-permissions`.
- Owner không có gói trả phí và (2026-12-05) máy phát triển chỉ có `claude`; không có `gemini` lẫn `agy`. Không runtime nào ngoài Claude Code có thể được probe thật lúc này.
- Spec cấm giả định capability chưa kiểm chứng; MVP nghiệm thu bằng Claude Code.

## Decision
We will hỗ trợ **cả hai** `gemini` và `agy` như hai runtime adapter độc lập cùng giao diện `RuntimeAdapter`, mỗi adapter với định danh runtime riêng; capability của cả hai ở `unknown` cho tới khi probe thật thành công, còn Claude Code là runtime duy nhất bắt buộc cho nghiệm thu MVP.

## Options considered
1. **Hai adapter riêng, cùng khung (chọn)**: đúng thực tế hai CLI có cờ/định dạng khác nhau, người dùng chọn cái họ có; chi phí là thêm một adapter và một bộ test giả lập.
2. **Một adapter "Google" tự nhận diện `gemini` hoặc `agy`**: ít mã hơn nhưng trộn hai hợp đồng đầu ra khác nhau, dễ suy diễn capability sai.
3. **Chỉ Gemini CLI (giữ ADR 0008)**: bỏ nhóm người dùng đã chuyển sang `agy`.
4. **Chỉ Antigravity**: trái chữ FR-003.

## Consequences
- Positive: không phụ thuộc quota của runtime nào; capability luôn bám bằng chứng; thêm runtime mới sau này theo cùng khung.
- Negative / cost: hai bộ parser đầu ra và hai bộ test giả lập; phần "tích hợp thật" cho Gemini/Antigravity có thể chỉ đạt mức mã nguồn + test giả lập tới khi có máy cài CLI; phải nói rõ trong báo cáo nghiệm thu.
- Follow-ups / how to revisit: xem lại khi (a) có máy cài `gemini` hoặc `agy` đã đăng nhập để chạy probe, (b) tài liệu `agy` đổi cờ headless, (c) owner đổi gói. Nếu probe cho thấy hai CLI cùng định dạng, cân nhắc hợp nhất parser (không hợp nhất định danh runtime).

## Evidence
- ADR 0008, `docs/spikes/2026-12-05-runtime-cli-spike.md`.
- Tài liệu `agy`: https://antigravity.google/docs/cli/reference/ và https://antigravity.google/docs/cli/headless/ (đọc qua tìm kiếm 2026-12-05; chưa chạy thử trên máy).
