# MOD-10 — Skills & Tools

## 1. Mục đích và giá trị người dùng

Skills & Tools quản lý tài nguyên có thể bổ sung cho agent như skill hướng dẫn và tool hành động, giúp người dùng biết registry nào khả dụng, cái gì được gán và quyền nào cho phép gọi tool. Module giữ trạng thái capability/assignment/provenance minh bạch.

## 2. Phạm vi và mức ưu tiên

**MOD-10; P1 theo catalog và FR-014/FR-042/FR-053.**

- P1: registry lifecycle; import/register skill/tool; enable/disable; gán theo agent/project/workflow; compatibility check; timeout; permission; kết quả thất bại.
- Không thuộc tiêu chí nghiệm thu MVP. Không tự động phát hiện hoặc kích hoạt tool như capability đã xác minh; không thực thi ngoài quyền.
- Ngoài phạm vi: cung cấp runtime capability thật thay MOD-01/02, quyết định approval thay MOD-09, kết nối MCP thay MOD-11, điều phối run thay MOD-07.
- Ràng buộc nền tảng: một người dùng trên một máy cá nhân; Ubuntu/Linux và Windows ban đầu, macOS sau kiểm chứng; mọi capability riêng phải evidence.
- P0 is MVP-required; P1/P2 must not be promoted into MVP acceptance criteria.

## 3. Vai trò và quan hệ module

- **Người dùng:** import, enable/disable, gán và xem nguồn/permission của skill/tool.
- **Agent:** nhận cấu hình skill/tool chỉ trong quyền được cấp; snapshot assignment liên quan được MOD-02/07 giữ.
- **Quan hệ module:** MOD-02 sở hữu agent assignment/context; MOD-09 kiểm tra action permission/approval; MOD-11 cung cấp tool MCP nếu được triển khai; MOD-07 gọi tool trong run; MOD-08/16 hiển thị và lưu kết quả/event.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Registry đã có bản ghi hợp lệ; tool/skill chỉ được dùng khi runtime và permission evidence tương thích; agent/project/workflow tồn tại nếu được gán.

**Luồng chính:**
1. Người dùng đăng ký hoặc import skill/tool cùng metadata, nguồn, endpoint/capability mô tả và trạng thái sẵn có.
2. Hệ thống xác thực schema cần thiết, compatibility với runtime khi biết, và quyền cần thiết.
3. Người dùng enable/disable hoặc gán resource tới agent/project/workflow.
4. Trước khi run/action sử dụng tool, hệ thống kiểm tra assignment, runtime capability và MOD-09 permission.
5. Khi gọi tool, hệ thống ghi invocation, timeout/lifetime, kết quả hoặc lỗi; không đổi state nhiệm vụ nếu thiếu evidence.
6. Người dùng xem nguồn cấu hình được áp dụng và trạng thái tool; assignment thay đổi sau run không sửa snapshot run cũ.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| ST-001 | P1 | Cung cấp registry skill/tool với đăng ký/import, metadata nguồn, enable/disable và trạng thái khả dụng. | FR-053 |
| ST-002 | P1 | Cho phép gán skill/tool theo agent/project/workflow theo quyền; hiển thị nguồn cấu hình được áp dụng trong run/session. | FR-014 |
| ST-003 | P1 | Từ chối hoặc cảnh báo assignment không tương thích runtime/capability; trạng thái chưa xác minh là unknown/unsupported. | FR-014, FR-053 |
| ST-004 | P1 | Kiểm tra permission của từng tool/action trước thực thi; không mở quyền hoặc bỏ qua approval. | FR-042 |
| ST-005 | P1 | Ghi invocation, assignment source, timeout, kết quả/lỗi và correlation tới run/task/session khi có. | FR-053 |
| ST-006 | P1 | Khi tool hết timeout hoặc thất bại, phân loại lỗi và giữ evidence thay vì giả định action đã thành công. | FR-058 |
| ST-007 | P1 | Không nâng một registry/tool thành P0 capability hay MVP; P1 feature chưa triển khai không hiển thị khả dụng. | FR-053 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Skill: `draft`, `available`, `enabled`, `disabled`, `unsupported`, `unknown`, `error`.
- Tool: cùng trạng thái cộng `invoking`, `succeeded`, `failed`, `timeout`, `awaiting approval`.
- Registry bản ghi lưu source, metadata, compatibility evidence, version nếu có và timestamp xác minh.
- Assignment lưu target, scope, grant/permission và provenance; thay đổi không mutate snapshot/lịch sử run.
- Timeout chỉ theo giới hạn cấu hình được xác nhận; không tự đặt timeout/claim success.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Import thiếu metadata hoặc schema: lưu error/draft; không enable ngầm.
- Runtime không hỗ trợ: đánh dấu unsupported/unknown; không gọi tool.
- Permission thiếu: chặn hoặc chuyển MOD-09 approval; pending/denied không được thực thi.
- In-workspace tool action được phép theo grant; destructive/outside workspace cần approval.
- Tool trả kết quả mâu thuẫn/trùng: giữ invocation kết quả/evidence; không overwrite run state.
- Timeout/retry: phân loại retryable/user action/terminal theo MOD-16; retry tạo attempt không xóa lỗi cũ.
- Recovery: không phát lại tool action nếu không xác minh an toàn/idempotent; yêu cầu người dùng khi cần.

## 8. Tiêu chí nghiệm thu

```gherkin
Given module skill/tool P1 đã được triển khai
When người dùng import một tool hợp lệ
Then registry lưu source/metadata và tool chỉ ở enabled/available sau validation tương thích

Given agent được gán một skill/tool
When run bắt đầu
Then snapshot/run hiển thị skill/tool và nguồn assignment đã áp dụng

Given runtime chưa xác minh tool capability
When agent yêu cầu gọi tool
Then tool không chạy và UI hiển thị unknown/unsupported

Given tool action cần quyền chưa được grant
When agent yêu cầu thực thi
Then action chặn hoặc tạo approval; không thực thi khi pending hoặc denied

Given tool action timeout
When kết quả timeout được ghi nhận
Then invocation hiển thị timeout và không được ghi như succeeded

Given destructive hoặc outside-workspace action
When agent yêu cầu thực thi
Then MOD-09 yêu cầu approval trước bất kỳ action nào

Given P1 chưa được triển khai
When người dùng xem module MVP
Then skill/tool management không được tuyên bố là sẵn có
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-02, MOD-09; tích hợp MOD-07/08/11/16.
- Registry format, package/source policy, timeout default-by-user và lifecycle công cụ cụ thể để plan xác định; không sửa FR/P0 scope.
- P1 chỉ; deferred khỏi MVP acceptance.
