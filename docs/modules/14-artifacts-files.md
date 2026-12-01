# MOD-14 — Artifacts & Files

## 1. Mục đích và giá trị người dùng

Artifacts & Files liên kết tệp/kết quả với project và ngữ cảnh tạo ra chúng, để người dùng truy ngược nguồn, phát hiện tệp thiếu hoặc thay đổi đồng thời và truy cập metadata dù file không còn tồn tại. Version/preview/diff là P1.

## 2. Phạm vi và mức ưu tiên

**MOD-14; P0 cho artifact linkage và source of origin; versioning/preview/diff P1.**

- **P0:** artifact liên kết project và context task/session/run; origin actor/tool/action; metadata/đường dẫn/source; missing file; changed concurrently; liên kết từ timeline/task.
- **P1:** lịch sử version/checksum/preview/so sánh diff (FR-021); cách ly thay đổi agent để giảm conflict (FR-022).
- Ngoài phạm vi: thay đổi artifact ngoài approval/quyền; tự tạo source origin; suy ra file success khi không có evidence; content isolation P1 không bắt buộc MVP.
- Ràng buộc nền tảng: local-first, Linux/Windows ban đầu, macOS sau kiểm chứng; in-workspace access allowed, destructive/outside scope approval.

## 3. Vai trò và quan hệ module

- **Người dùng:** xem, mở khi quyền cho phép, xử lý file conflict/missing và approval thay đổi.
- **Agent/tool:** tạo/sửa artifact trong scope; action và provenance phải được evidence ghi nhận.
- **Quan hệ module:** MOD-03 project/workspace; MOD-04 task; MOD-05 session; MOD-07 run; MOD-08 timeline; MOD-09 permissions/approval; MOD-16 persistence/recovery.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Project/workspace exists hoặc context bị đánh dấu unavailable; artifact có stable identity khi lưu; source origin có actor và context khi có.

**Luồng chính:**
1. Khi agent/tool/action tạo, sửa hoặc tham chiếu artifact, hệ thống thu metadata, project và task/session/run liên quan.
2. Artifact phải liên kết project và tối thiểu một context tạo ra nó (task/session/run) khi context tồn tại.
3. Người dùng xem origin, context và trạng thái file; source file/checksum P1 nếu có.
4. Hệ thống kiểm tra file availability và concurrent/external changes trước khi hiển thị hoặc cho phép action.
5. Missing, changed ngoài app hoặc conflict được hiển thị không overwrite; destructive/outside action cần MOD-09 approval.
6. P1 version/preview/diff chỉ hiển thị khi evidence/checkpoint tồn tại; không claim isolation/version nếu chưa triển khai.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| AF-001 | P0 | Mỗi artifact liên kết project và context task/session/run tối thiểu khi context tồn tại. | FR-020 |
| AF-002 | P0 | Ghi source of origin gồm actor, action/tool, timestamp và run/task/session liên quan khi có. | FR-020, FR-036 |
| AF-003 | P0 | Khi file thiếu, di chuyển, inaccessible hoặc ngoài scope, hiển thị trạng thái thay vì artifact như available. | FR-020 |
| AF-004 | P0 | Phát hiện thay đổi đồng thời/external và giữ evidence; không ghi đè file thay đổi ngoài context nếu chưa xác nhận. | FR-020 |
| AF-005 | P0 | Chỉ cho action destructive hoặc ngoài workspace sau approval; in-workspace read/write trong grant được kiểm tra quyền. | FR-041, FR-042 |
| AF-006 | P1 | Khi triển khai, lưu version/checksum/preview và cung cấp so sánh thay đổi có provenance. | FR-021 |
| AF-007 | P1 | Khi triển khai, hỗ trợ cách ly thay đổi agent để giảm conflict; không tuyên bố isolation nếu không bằng chứng. | FR-022 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Artifact: `available`, `missing`, `moved`, `inaccessible`, `changed concurrently`, `conflict`, `unknown`, `pending approval`.
- Metadata tối thiểu stable ID, project, path/name hoặc content origin, context, origin actor/action, timestamp, persistence evidence.
- P0 artifact metadata có thể lưu khi file external không truy cập được; không đổi missing thành available.
- P1 version chỉ sau evidence lưu; checksum/preview/diff không tự bịa.
- Simultaneous writes được reconciled theo evidence/user decision; không silently overwrite.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Missing/moved: giữ metadata/link provenance, nêu path/time/status; không xóa history.
- Outside workspace/destructive: approval cần MOD-09 trước action.
- Permission revoke: mark inaccessible/restricted; không mở file bằng cached content.
- Concurrent change: show both provenance/state; yêu cầu người dùng/lock policy xử lý; không auto merge P1 nếu chưa triển khai.
- Persistence failure: artifact record chưa xác nhận lưu không được claim created/saved.
- Recovery: reload metadata/evidence; không auto rewrite; external change kiểm tra lại và cập nhật state.

## 8. Tiêu chí nghiệm thu

```gherkin
Given agent tạo file trong project/task/run hợp lệ
When artifact được ghi
Then artifact liên kết project và context task/session/run cùng source origin/evidence

Given artifact metadata đã lưu nhưng file bị xóa khỏi workspace
When người dùng xem artifact
Then UI hiển thị missing và giữ metadata/lineage

Given hai agent sửa cùng artifact đồng thời
When hệ thống nhận thay đổi
Then UI hiển thị changed concurrently/conflict và không overwrite ngầm

Given agent yêu cầu xóa file trong workspace
When action chưa được approval
Then action dừng tại awaiting approval

Given file nằm ngoài granted workspace
When agent yêu cầu truy cập/sửa
Then action không chạy và yêu cầu approval/modifier scope

Given P1 version/preview/diff chưa được triển khai
When người dùng xem artifact
Then hệ thống không tuyên bố version/diff/preview capability

Given P1 isolation chưa triển khai
When nhiều agent sửa cùng project
Then conflict P0 vẫn được phát hiện và không claim isolation đã hoạt động
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-03–MOD-05, MOD-07–MOD-09 và MOD-16.
- P1 checksum/version/storage, preview/diff format và isolation mechanism để plan xác định.
- P0 linkage/origin/missing/concurrent behavior không thay FR-020; P1 không thuộc MVP acceptance.
