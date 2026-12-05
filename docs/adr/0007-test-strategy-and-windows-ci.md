# 7. Chiến lược kiểm thử và CI Windows

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner, PM

## Context
Ubuntu/Linux và Windows là nền tảng mục tiêu; owner không có máy Windows. Repo đã có remote GitHub (`origin`).

## Decision
We will dùng **Vitest** cho unit/integration (`npm test` thoát khác 0 khi fail), **Playwright** cho e2e, và GitHub Actions matrix `ubuntu-latest` + `windows-latest` (Node 22) chạy `npm ci`, `lint`, `typecheck`, `test`, `build` cho mọi push/PR. Script npm phải đa nền tảng (không dùng cú pháp chỉ có trên bash). Test hành vi riêng Windows (path, dừng cây tiến trình) viết thành test có điều kiện theo `process.platform`, chạy thật trên runner Windows.

## Options considered
1. **Matrix CI Ubuntu + Windows (chọn)**: bằng chứng thật cho Windows mà không cần máy. Cost: vòng phản hồi chậm hơn, chỉ biết kết quả sau khi push.
2. **Chỉ kiểm thử Linux**: rủi ro lệch Windows tới muộn.
3. **VM Windows cục bộ**: không khả dụng.

## Consequences
- Positive: phát hiện sớm lỗi path/shim/tiến trình trên Windows.
- Negative / cost: cần push nhánh để có kết quả (cần quyền push của owner); runner Windows không có CLI Claude/Gemini nên e2e với runtime thật chỉ chạy trên máy owner.
- Revisit khi: thời gian CI vượt ~10 phút hoặc cần thêm macOS.

## Evidence
- `.github/workflows/ci.yml`.
