# 1. Backend stack: Fastify và Zod

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner (duyệt bộ công nghệ ngày 2026-12-05), PM

## Context
Thiết kế (`docs/design/architecture.md`) hoãn việc chọn HTTP framework, thư viện validation và API envelope sang giai đoạn plan. Backend là trust boundary: phải validate mọi payload ở runtime, kiểm tra Host/Origin, allow-list route, và chia sẻ kiểu với client React.

## Decision
We will dùng **Fastify** làm HTTP server và **Zod** làm schema validation; schema Zod nằm ở `src/shared/schemas` và là nguồn duy nhất sinh kiểu TypeScript cho `ApiRequest/ApiResult/DomainEvent`.

## Options considered
1. **Fastify + Zod (chọn)**: hook `onRequest` gọn cho kiểm tra Host/Origin, `inject()` giúp test tích hợp không cần mở cổng, hiệu năng tốt, hệ plugin trưởng thành. Cost: một lớp nhỏ để nối Zod với route.
2. **Express + Zod**: quen thuộc hơn nhưng không có test `inject` sẵn, middleware lỏng hơn, TypeScript kém chặt.
3. **Node `http` thuần**: ít dependency nhưng phải tự viết routing, parsing, error mapping; tăng rủi ro bảo mật.

## Consequences
- Positive: một nguồn schema cho client và server; test tích hợp nhanh.
- Negative / cost: phụ thuộc hệ Fastify; cần quy ước ánh xạ `ErrorEnvelope` ↔ HTTP status (ghi ở contracts khi triển khai).
- Revisit khi: Fastify gây vướng bundling/đóng gói cho Windows hoặc có lỗ hổng không vá được.

## Evidence
- `docs/design/architecture.md` (mục "Plan decisions explicitly deferred"), `docs/design/contracts.md`.
