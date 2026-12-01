# MOD-11 — MCP Manager

## 1. Mục đích và giá trị người dùng

MCP Manager giúp người dùng đăng ký, cấu hình và quan sát server MCP, discovery tool/resource/prompt và gán quyền truy cập. Module không hứa kết nối thành công khi chưa có xác nhận.

## 2. Phạm vi và mức ưu tiên

**MOD-11; P1 theo FR-047 và FR-053.**

- P1: đăng ký/cấu hình, connect/disconnect, discovery tool/resource/prompt, trạng thái kết nối và gán quyền theo agent/project.
- Không thuộc MVP acceptance. Không biến server chưa kết nối thành capability; không thực thi action/ở ngoài grant.
- Ngoài phạm vi: định nghĩa permission thay MOD-09, quản lý tool nội bộ thay MOD-10, điều phối runtime thay MOD-01/07.
- Ràng buộc nền tảng: local-first một người dùng; Linux/Windows trước, macOS sau kiểm chứng; capability/delivery evidence bắt buộc.

## 3. Vai trò và quan hệ module

- **Người dùng:** đăng ký, cấu hình, connect/disconnect, xem discovery và gán quyền.
- **Agent:** dùng tool/resource/prompt MCP chỉ khi server được kết nối và permission grant tương thích.
- **Quan hệ module:** MOD-09 áp dụng quyền/approval; MOD-10 quản lý assignment của tool phát hiện; MOD-01/02 xác minh runtime/agent compatibility; MOD-08/16 quan sát/lưu state.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Cấu hình server có source/endpoint hoặc transport evidence hợp lệ; người dùng xác nhận hành động kết nối; quyền liên quan tồn tại.

**Luồng chính:**
1. Người dùng thêm/cấu hình MCP server với metadata nguồn và configuration đã xác minh.
2. Hệ thống kiểm tra cấu hình, yêu cầu capability/transport nếu cần và bắt đầu connect.
3. Chỉ sau evidence từ server, hệ thống đánh dấu connected và discovery tool/resource/prompt.
4. Người dùng xem danh sách được discovery và gán quyền theo agent/project trong giới hạn MOD-09.
5. Agent/tool chỉ dùng capability khi server còn connected, discovery xác nhận và permission tồn tại.
6. Người dùng disconnect; hệ thống ghi kết quả disconnect và ngăn invocation mới.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| MC-001 | P1 | Cho phép đăng ký/cấu hình server MCP và hiển thị source/configuration đã lưu. | FR-053 |
| MC-002 | P1 | Hỗ trợ connect/disconnect; trạng thái chỉ chuyển connected/succeeded sau evidence server xác nhận. | FR-053 |
| MC-003 | P1 | Discovery tool/resource/prompt chỉ hiển thị sau phản hồi server xác minh; unsupported action được nêu rõ. | FR-053 |
| MC-004 | P1 | Gán quyền MCP theo agent/project/action/resource thông qua MOD-09; không tự cấp quyền. | FR-047, FR-053 |
| MC-005 | P1 | Kiểm tra connection/capability trước invocation và ghi kết quả/lỗi theo correlation. | FR-053 |
| MC-006 | P1 | Cung cấp trạng thái kết nối, nguyên nhân lỗi và next action; không che lỗi bằng connected. | FR-053 |
| MC-007 | P1 | Không quảng bá hoặc bật MCP management như P0 nếu chưa triển khai. | FR-053 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Server: `draft`, `configured`, `connecting`, `connected`, `disconnected`, `failed`, `unknown`, `unsupported`.
- Discovery: item chỉ có theo loại được server xác nhận và provenance discovery.
- Config/secret lưu theo policy hợp lệ; UI không hiển thị secret ngoài mức người dùng cần.
- Disconnect success chỉ theo evidence; invocation trong khi pending không được claim delivered.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Connect timeout/REFUSED/auth error: hiển thị failed/unknown, timestamp, context và next action; không fallback sang server khác ngầm.
- Discovery thay đổi/lỗi một phần: giữ danh sách đã xác nhận kèm nguồn/phiên discovery; item chưa xác nhận không được gọi.
- Unsupported tool/resource/prompt: hiển thị unsupported hoặc unavailable.
- Permission: thiếu grant/block/approval; destructive/outside workspace require approval.
- Server mất kết nối: active invocation giữ unknown/pending theo evidence; không ghi succeeded do disconnect; không retry vô hạn.
- Recovery/reconnect: chỉ tạo lại connection khi an toàn và được chứng minh; không replay invocation chưa xác minh; cập nhật MOD-08/16.

## 8. Tiêu chí nghiệm thu

```gherkin
Given người dùng cấu hình MCP server hợp lệ
When server xác nhận kết nối
Then server hiển thị connected và discovery được bắt đầu theo evidence

Given server chưa xác nhận connect
When người dùng xem trạng thái
Then trạng thái là connecting/unknown/failed và không hiện connected

Given server trả danh sách tool/resource/prompt
When discovery hoàn tất
Then từng item có nguồn discovery và trạng thái supported/unsupported

Given agent yêu cầu MCP action ngoài grant
When invocation được yêu cầu
Then action bị chặn hoặc đi approval và không vượt quyền

Given server ngắt kết nối trong invocation
When kết quả không xác minh
Then invocation không hiển thị succeeded và state/next action được ghi rõ

Given MCP Manager chưa triển khai
When người dùng xem MVP
Then không có capability kết nối MCP được tuyên bố sẵn có
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-09 và MOD-10; tích hợp MOD-08/16; capability runtime/tool được MOD-01/02 xác minh.
- Transport, cấu trúc config, discovery cache/refresh và timeout để plan xác định; không thay FR hoặc P0 scope.
