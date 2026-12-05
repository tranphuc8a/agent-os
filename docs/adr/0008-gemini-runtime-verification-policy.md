# 8. Chính sách kiểm chứng runtime Gemini CLI

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
FR-003 yêu cầu tích hợp Claude Code và Gemini CLI khi đã cài và cấu hình. Owner có thể cài Gemini CLI nhưng không có gói trả phí; tính khả dụng của free tier cho headless chưa được xác minh (spike đang tìm hiểu). Spec cấm giả định capability chưa kiểm chứng.

## Decision
We will viết adapter Gemini theo cùng `RuntimeAdapter`, nhưng capability của nó giữ `unknown` cho tới khi probe thật thành công trên máy có CLI đã đăng nhập; nghiệm thu MVP ("≥2 agent qua runtime thật") dùng Claude Code làm runtime bắt buộc, Gemini là bổ sung nếu probe verified.

## Options considered
1. **Adapter + capability unknown tới khi probe (chọn)**: đúng nguyên tắc spec, không chặn MVP.
2. **Chặn MVP chờ Gemini hoạt động**: phụ thuộc gói/quota ngoài tầm kiểm soát.
3. **Bỏ Gemini khỏi MVP**: trái FR-003.

## Consequences
- Positive: MVP không phụ thuộc quota Gemini; vẫn thể hiện đúng "unknown".
- Negative / cost: FR-003 phần Gemini có thể chỉ đạt mức "tích hợp có mã nguồn + test giả lập" nếu không probe thật được; phải ghi rõ trong báo cáo nghiệm thu.
- Revisit khi: owner đăng ký gói hoặc free tier xác nhận dùng được cho headless.

## Evidence
- `docs/spikes/2026-12-05-runtime-cli-spike.md`.
- Phát hiện spike (2026-12-05, nguồn Google, chưa tự xác minh): từ 2026-06-18 Gemini CLI không còn phục vụ người dùng free đăng nhập Google; nhóm này chuyển sang Antigravity CLI (`agy`). Gemini CLI còn dùng được với Code Assist Standard/Enterprise và API key trả phí; API key miễn phí của AI Studio chưa rõ. Cần quyết định sản phẩm: giữ "Gemini CLI" hay thay/thêm `agy` trong FR-003.
