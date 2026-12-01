# MOD-02 — Agent Registry

## 1. Mục đích và giá trị người dùng

Agent Registry giúp người dùng tạo cấu hình agent có vai trò và runtime rõ ràng, tái sử dụng, chỉnh sửa hoặc vô hiệu hóa agent mà không làm thay đổi lịch sử run.

## 2. Phạm vi và mức ưu tiên

**MOD-02; P0; template và skill/tool P1.**

- Trong P0: tạo, sửa, sao chép, bật/tắt, xóa agent; thông tin cấu hình cốt lõi; snapshot cấu hình của run; cảnh báo/từ chối cấu hình không tương thích runtime; xử lý agent đang được sử dụng.
- Trong P1 nhưng không thuộc tiêu chí MVP: template vai trò sẵn có; nhận skill/tool, xem nguồn cấu hình skill/tool áp dụng.
- Ngoài phạm vi: khẳng định model/skill/tool khả dụng nếu runtime chưa xác minh; tự cấp quyền hoặc thay đổi snapshot lịch sử.

## 3. Vai trò người dùng và quan hệ module

- Vai trò: người dùng máy cá nhân quản lý agent.
- Quan hệ: dùng capability MOD-01; agent được MOD-05 liên kết với session và MOD-04/MOD-07 dùng để phân vai task/run.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Runtime đã được đăng ký hoặc phát hiện; người dùng chọn runtime; capability tương thích đã được xác minh ở mức cần thiết.

**Luồng chính:**
1. Người dùng tạo agent, nhập tên, vai trò/mô tả, runtime, chỉ dẫn.
2. Có thể cấu hình P0/metadata có hỗ trợ như model, workspace mặc định, giới hạn, định dạng đầu ra và quyền đã biết.
3. Registry kiểm tra cấu hình với capability runtime. Thiết lập không hỗ trợ hoặc chưa xác minh được từ chối/cảnh báo rõ ràng.
4. Người dùng lưu agent ở trạng thái enabled hoặc disabled.
5. Khi agent tham gia run/session, hệ thống lưu snapshot cấu hình dùng trong lần chạy; thay đổi sau này không thay đổi snapshot lịch sử.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR |
|---|---:|---|---|
| AG-001 | P0 | Cho phép tạo, chỉnh sửa, sao chép, bật/tắt và xóa agent. | FR-009 |
| AG-002 | P0 | Agent có tên, vai trò/mô tả, runtime và chỉ dẫn; model, workspace mặc định, giới hạn và định dạng đầu ra là cấu hình nếu được hỗ trợ. | FR-010 |
| AG-003 | P0 | Bảo toàn snapshot agent dùng ở mỗi run/session đã bắt đầu; chỉnh sửa agent sau đó không thay snapshot. | FR-011 |
| AG-004 | P0 | Từ chối hoặc cảnh báo cấu hình dùng capability không được runtime hỗ trợ; nếu chưa xác minh thì ghi unknown. | FR-012 |
| AG-005 | P0 | Hướng dẫn người dùng sửa cấu hình hoặc đổi runtime thay vì tự thay capability. | FR-012 |
| AG-006 | P0 | Khi xóa agent đang active, đang được session/run tham chiếu hoặc đang xử lý task, yêu cầu xác nhận và nêu tác động. | FR-009 |
| AG-007 | P0 | Khi disabled, không cho agent bắt đầu run mới; lịch sử/cấu hình/snapshot hiện có vẫn xem được. | FR-009 |
| AG-008 | P1 | Cung cấp template Orchestrator, Architect, Researcher, Developer, Reviewer, Tester, Project Manager, Documenter khi tính năng được triển khai sau MVP. | FR-013 |
| AG-009 | P1 | Cho phép agent nhận skill/tool theo quyền và hiển thị nguồn cấu hình áp dụng; không đưa P1 vào MVP acceptance. | FR-014 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- Agent có thể `draft`, `enabled`, `disabled`, `in use`, `archived` hoặc `deleted` theo khả năng dữ liệu đã lưu.
- Tên và runtime không được để trống; chỉ dẫn không được để trống nếu sản phẩm yêu cầu agent thực thi.
- Snapshot ghi cấu hình đã áp dụng, runtime/capability đã xác minh và thời điểm bắt đầu; không ghi content bí mật ngoài điều kiện lưu trữ đã cho phép.
- Copy agent tạo cấu hình mới độc lập; không sao chép lịch sử run hay snapshot thành thay đổi mới ngầm.
- Xóa khác lưu trữ: dữ liệu tham chiếu vẫn có thể được xem; không chấp nhận xóa làm mất lịch sử chưa xác nhận.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- Agent đang chạy: cảnh báo/hành động xóa dừng ở xác nhận; không mặc định kết thúc session/run.
- Runtime bị gỡ hoặc capability thay đổi: agent giữ snapshot cũ, trạng thái cấu hình mới chuyển `unknown/unsupported`; run mới không được khởi chạy đến khi người dùng xử lý.
- Cấu hình không tương thích: block lưu hoặc cảnh báo theo mức bằng chứng; không âm thầm thay runtime/capability.
- Snapshot thiếu: không biểu diễn agent như đã tham gia thành công; hiển thị thiếu bằng chứng.
- Khôi phục: nếu agent/snapshot an toàn có thể tiếp tục bước; thay đổi agent giữa run không tự áp dụng. Yêu cầu người dùng xác nhận với bước không xác định an toàn.

## 8. Tiêu chí nghiệm thu

```gherkin
Given runtime đã xác minh hỗ trợ capability cần thiết
When người dùng tạo agent với tên, vai trò, runtime và chỉ dẫn
Then agent được lưu ở trạng thái enabled hoặc draft theo lựa chọn và sẵn sàng cho session/run mới

Given runtime không hỗ trợ một capability trong cấu hình
When người dùng lưu agent
Then hệ thống từ chối hoặc cảnh báo capability không hỗ trợ và không thay runtime ngầm

Given một agent đã tham gia một run
When người dùng sửa agent
Then snapshot của run cũ giữ cấu hình cũ và run mới chỉ dùng cấu hình đã lưu mới

Given agent đang active trên session hoặc task
When người dùng yêu cầu xóa
Then hệ thống yêu cầu xác nhận, nêu session/task/run bị ảnh hưởng và không xóa ngầm lịch sử

Given template agent là tính năng P1 chưa được triển khai
When người dùng nhìn vào MVP
Then không có tiêu chí bắt buộc template trong nghiệm thu và registry vẫn hoạt động với agent tự tạo
```

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc: MOD-01, MOD-05, MOD-09 và catalog.
- Quyền, skill/tool P1, format model/provider cụ thể để lại cho các module liên quan sau khi capability được xác minh; không quyết định tại đây.
