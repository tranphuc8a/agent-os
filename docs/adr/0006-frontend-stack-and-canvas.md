# 6. Frontend: React, Vite, React Router và React Flow cho canvas

- Status: accepted
- Date: 2026-12-05
- Deciders: Project owner (yêu cầu dùng canvas cho workflow/sơ đồ/đồ thị), PM

## Context
UI-002/UI-003 yêu cầu trang run có canvas/timeline thể hiện agent, task, message, trạng thái và không chỉ dựa vào màu. Project owner chỉ định dùng canvas khi làm việc với workflow, sơ đồ, đồ thị. Visual workflow editor là P1; canvas hiển thị run là P0.

## Decision
We will dùng **React + Vite + React Router** cho client và **React Flow (`@xyflow/react`)** làm thư viện canvas/đồ thị cho màn hình run (P0) và làm nền cho editor workflow (P1 sau MVP). Trạng thái luôn có nhãn văn bản kèm màu. Thư viện UI chung (ví dụ Ant Design) chốt riêng khi bắt đầu Slice E.

## Options considered
1. **React Flow (chọn)**: node/edge tương tác, pan/zoom, tùy biến node bằng React, gần như chuẩn cho workflow UI. Cost: render node là DOM/SVG, cần ảo hóa khi đồ thị lớn.
2. **HTML canvas thuần (Konva, Pixi)**: hiệu năng cao với hàng nghìn phần tử nhưng khó truy cập (a11y) và tự làm tương tác; chưa cần ở quy mô 5 agent/10 task.
3. **Sơ đồ tĩnh (Mermaid/SVG)**: không tương tác, không đủ cho UI-002/UI-003.

## Consequences
- Positive: P0 canvas và P1 editor dùng chung nền tảng.
- Negative / cost: layout tự động cần thêm lib (ví dụ dagre/elkjs) khi tới lúc, sẽ xin duyệt riêng.
- Revisit khi: đồ thị vượt xa ~500 node hoặc đo thấy không đạt SC-003/SC-004.

## Evidence
- `docs/spec.md` UI-002, UI-003, SC-007.
