# MOD-15 — UI Experience

## 1. Mục đích và giá trị người dùng

UI Experience cung cấp một nơi duy nhất để người dùng một người trên máy cá nhân điều hướng project, task, agent, session, run, approval, artifact, usage và cấu hình. Giao diện làm rõ quan hệ, trạng thái theo bằng chứng và hành động khả dụng, đồng thời giúp người dùng can thiệp an toàn mà không giả định runtime hoặc kết nối đã thành công.

Module chủ yếu biến dữ liệu và hành vi do MOD-01–MOD-14 và MOD-16 cung cấp thành trải nghiệm quan sát, xác nhận và khôi phục có thể truy vết.

## 2. Phạm vi và mức ưu tiên

**MOD-15; P0 cho trải nghiệm điều hướng và điều khiển cốt lõi; tìm kiếm/lọc lịch sử và chế độ giao diện là P1 khi liên quan.**

- P0: điều hướng chính; trang Run Center/Canvas; trạng thái run/agent/task/session/node/approval; timeline; các drill-down; control chỉ theo capability; loading/empty/error/disconnected/permission-denied/recovery; xác nhận hành động phá hủy/tác động cao; optimistic rollback; cảnh báo trạng thái không phụ thuộc màu.
- P1: tìm kiếm/lịch sử nâng cao và bố phím/shortcut nâng cao (FR-040); accent, theme/light/dark hoặc tôn trọng theme hệ điều hành nếu khả thi (UI-008). Đây không phải điều kiện chặn MVP.
- Ngoài phạm vi: visual workflow editor hoặc dynamic orchestration P1; chi tiết quyền P1; báo cáo usage/budget P1; thay đổi state nghiệp vụ ở UI; suy ra capability thành công; pixel-perfect layout hoặc framework UI cụ thể.
- Ràng buộc kế thừa: phiên bản đầu tiên giả định một người dùng tương tác với một phiên ứng dụng trên máy cá nhân; Ubuntu/Linux và Windows là nền tảng mục tiêu ban đầu, macOS có thể bổ sung sau khi kiểm chứng.
- Mọi tính năng runtime là tùy chọn và chỉ hiển thị sau capability check. Không hiển thị trạng thái hoặc khả năng thành công nếu thiếu bằng chứng. P0 là bắt buộc cho MVP; P1 không được nâng thành tiêu chí nghiệm thu MVP.

## 3. Vai trò và quan hệ module

- **Người dùng duy nhất:** điều hướng, xác nhận chạy, đặt concurrency/retry cho run, gửi chỉ dẫn, pause/resume/stop/retry khi khả dụng, approve/deny và xử lý recovery.
- **Owner/contributor/reviewer:** vai trò task do MOD-04/MOD-06 cung cấp; UI chỉ hiển thị, không tự gán vai trò hay kết luận acceptance.
- **Quan hệ module:** MOD-01 cung cấp runtime/capability; MOD-02 agent; MOD-03 project/workspace; MOD-04 task; MOD-05 session; MOD-06 message/handoff; MOD-07 run/control/plan; MOD-08 timeline/realtime; MOD-09 approval/quyền; MOD-12 usage; MOD-14 artifact; MOD-16 persistence/reconnect/recovery.
- `docs/spec.md` là nguồn sự thật cho phạm vi, FR và trạng thái; module này không thay đổi ý nghĩa FR.

## 4. Điều kiện trước và luồng chính

**Điều kiện trước:** Người dùng truy cập ứng dụng local-first; project/workspace, runtime/agent/task/run liên quan đã tồn tại hoặc được biểu diễn là chưa khởi tạo; dữ liệu có source/event/capability/evidence tương ứng khi cần.

**Luồng điều hướng chính:**
1. Người dùng mở **Overview** để xem project hoạt động, task/run/session cần can thiệp và các cảnh báo approval/disconnected/error.
2. Người dùng chọn **Projects** để duyệt project và workspace; từ project có thể đi tới task, agent, session, run và artifact liên quan.
3. Từ **Tasks**, người dùng xem trạng thái, owner/contributor/reviewer, dependency, acceptance criteria và mở run/session/message/artifact liên quan.
4. Từ **Agents**, người dùng xem agent, runtime/capability, trạng thái theo run và mở session/run liên quan. Agent không đồng nghĩa với runtime hoặc session.
5. Từ **Sessions**, người dùng xem session riêng, output/lỗi, runtime và project/task/run liên kết; control runtime chỉ xuất hiện sau capability check.
6. Từ **Runs**, người dùng mở Run Center/Canvas để xem mục tiêu, plan/run snapshot, tiến độ, agent/task/node, timeline, approval, artifact, usage và action khả dụng.
7. Trước khi chạy, UI yêu cầu người dùng xác nhận run và đặt giới hạn concurrency/retry cần thiết. Thiếu xác nhận hoặc cấu hình bắt buộc thì không bắt đầu.
8. Trong run, UI cho pause/resume ở cấp điều phối khi run state cho phép và scheduler xác nhận dispatch gate; pause/resume trực tiếp session hoặc bước runtime chỉ khả dụng sau capability check. Stop/retry/instruction theo evidence/capability; approval destructive hoặc ngoài workspace được hiển thị như checkpoint riêng.
9. Notification hoặc artifact chỉ dẫn về run/task/session/message/approval/artifact nguồn bằng liên kết có định danh; người dùng có thể quay lại ngữ cảnh hiện tại.
10. Khi kết nối/storage/runtime gián đoạn, UI giữ bằng chứng cuối biết, hiển thị disconnected/unknown/out-of-sync và không suy ra completed/failed/cancelled.

**Sơ đồ điều hướng P0:**

```text
Overview
  ├─ Projects -> Project -> Tasks / Agents / Sessions / Runs / Artifacts
  ├─ Tasks -> Task -> Runs / Sessions / Messages / Artifacts / Approvals
  ├─ Agents -> Agent -> Sessions / Runs / Tasks / Messages
  ├─ Sessions -> Session -> Agent / Project / Task / Run / Messages / Output
  ├─ Runs -> Run Center / Canvas
  │            ├─ Goal / Snapshot / Concurrency / Retry
  │            ├─ Agents / Tasks / Nodes
  │            ├─ Timeline / Messages / Tool Actions / Errors
  │            ├─ Session / Artifact / Usage / Approval drill-down
  │            └─ Pause / Resume / Stop / Retry / Instruction
  ├─ Notifications / Artifacts -> Source entity -> Related context
  ├─ Skills/Tools -> Skills/Tools page
  ├─ Usage -> Usage page
  └─ Settings -> Settings page
```

Điểm nhập P1 như search/history có thể là overlay hoặc khu vực trong từng trang, không được thay điều hướng P0 cơ bản.

## 5. Yêu cầu chi tiết

| ID | Mức | Yêu cầu | FR/UI |
|---|---:|---|---|
| UX-001 | P0 | Cung cấp điều hướng chính tới Overview, Projects, Tasks, Agents, Sessions, Runs, Skills/Tools, Usage và Settings; mục chưa triển khai/capability chưa xác minh phải được nhãn rõ, không phải là tính năng MVP khả dụng. | UI-001 |
| UX-002 | P0 | Navigation map giữ ngữ cảnh entity: project chứa tài nguyên liên quan, task chứa run/session/message/artifact/approval, session chứa agent/project/task/run khi có. | UI-001, FR-039 |
| UX-003 | P0 | Mỗi Run Center/Run Overview hiển thị mục tiêu, trạng thái run, tiến độ có nguồn, plan/snapshot, agent/task/node, timeline và action khả dụng. | UI-002, FR-034–FR-037 |
| UX-004 | P0 | Canvas/timeline phân biệt entity và quan hệ agent–task–message–session–run–artifact bằng nhãn, liên kết và trạng thái văn bản; không phụ thuộc màu. | UI-003, FR-034–FR-036, FR-039 |
| UX-005 | P0 | Run overview giữ riêng trạng thái run, từng task/node, agent và session; terminal text không suy ra state thực thể khác. | UI-002, FR-034–FR-035 |
| UX-006 | P0 | Timeline run hiển thị event, message, tool action, lỗi, artifact và approval theo thời điểm, nguồn và liên kết ngữ cảnh khi có. | UI-002, FR-036 |
| UX-007 | P0 | Task drill-down hiển thị status, owner/contributor/reviewer, dependency, acceptance criteria, run/session/message/artifact liên quan. | FR-017–FR-019, FR-025, FR-039 |
| UX-008 | P0 | Agent drill-down hiển thị runtime, capability đã xác minh, trạng thái theo run/session/task và giới hạn/action chưa hỗ trợ. | FR-009–FR-012, FR-039 |
| UX-009 | P0 | Session drill-down hiển thị trạng thái session riêng, runtime, output/lỗi gần nhất, project/task/agent/run và control capability-dependent. | FR-004–FR-008, FR-038–FR-039 |
| UX-010 | P0 | Message drill-down hiển thị sender/recipient, type, timestamp, send/receive state, task/run/session context và handoff fields còn thiếu/có dữ liệu. | FR-027–FR-029 |
| UX-011 | P0 | Artifact drill-down hiển thị ID/đường dẫn hoặc origin đã lưu, project/context, source actor/action, trạng thái available/missing/moved/inaccessible/conflict và liên kết run/task/session. | FR-020, FR-036 |
| UX-012 | P0 | Approval drill-down hiển thị requester/action/target/scope/run, hậu quả đã biết, trạng thái quyết định và audit context; approve/deny không claim action thành công. | FR-042–FR-046 |
| UX-013 | P0 | Pause/resume run ở cấp điều phối không phụ thuộc native runtime pause: UI phản ánh scheduler gate, bước/session đang chạy và trạng thái pending/paused/resumed theo evidence. Pause/resume trực tiếp session/bước runtime cần capability; stop/retry/instruction cần evidence/capability phù hợp. Người dùng xác nhận run ban đầu và concurrency/retry. | UI-002, FR-037–FR-038, FR-045 |
| UX-014 | P0 | Trạng thái retry hiển thị attempt mới liên kết lần trước, nguyên nhân và giới hạn người dùng đã đặt; không tạo retry ngầm hoặc xóa lịch sử. | FR-037, FR-045, FR-059 |
| UX-015 | P0 | Hiển thị bằng nhãn văn bản rõ cho lỗi, awaiting approval, disconnected, out of sync, permission denied, unknown và usage estimated/unavailable. | UI-004, FR-050, FR-058, FR-060 |
| UX-016 | P0 | Notification dẫn đến nguồn entity và giữ liên kết ngược về context; chỉ được đánh dấu delivered/read theo bằng chứng tương ứng. | FR-028, FR-036 |
| UX-017 | P0 | Loading dùng trạng thái không xác định, có phạm vi tải và khả năng hủy/chờ nếu biết; không trình bày như completed. | UI-004, FR-057–FR-058 |
| UX-018 | P0 | Empty state nêu thực thể/điều kiện chưa có và action hợp lệ kế tiếp; không bịa dữ liệu hoặc thành công. | UI-001 |
| UX-019 | P0 | Error và permission-denied nêu state, timestamp/nguồn khi có, đối tượng bị ảnh hưởng và next action; không che lỗi bằng state tổng hợp. | UI-004, FR-042, FR-058 |
| UX-020 | P0 | Thao tác destructive hoặc tác động cao phải xác nhận đối tượng, target/scope và hậu quả đã biết trước execution; in-workspace read/write vẫn tuân thủ scope; outside/destructive cần approval. | UI-005, FR-041–FR-044 |
| UX-021 | P0 | Thay đổi UI lạc quan chỉ được giữ khi có persistence acknowledgement; rollback hoặc thông báo lỗi rõ ràng nếu lưu thất bại và không suy ra action thành công. | UI-007, FR-056 |
| UX-022 | P0 | Realtime disconnect giữ state cuối biết, timestamp gián đoạn, trạng thái reconnect/sync và không đổi completed/failed/cancelled; event reconcile sau reconnect không tạo duplicate hoặc lùi state. | FR-060, FR-056 |
| UX-023 | P1 | Cung cấp tìm kiếm/lọc/xem lại lịch sử run, event, task, session khi FR-040 được triển khai; P1 không bắt buộc cho MVP. | UI-006, FR-040 |
| UX-024 | P1 | Shortcut/bộ phím nâng cao và lịch sử điều hướng nâng cao có thể bổ sung sau MVP; core P0 phải hoạt động bằng điều hướng và control có nhãn rõ. | UI-006 |
| UX-025 | P1 | Hỗ trợ light/dark hoặc tôn trọng theme hệ điều hành nếu khả thi; không coi theme là điều kiện MVP hoặc chứng minh capability. | UI-008 |

## 6. Trạng thái, dữ liệu và quy tắc xác thực

- **Dữ liệu bắt buộc của run:** goal, run ID, plan/snapshot, concurrency/retry đã xác nhận, trạng thái, timestamp/source của transition, các agent/task/node liên quan, timeline, actions và approval/pending issues.
- **Dữ liệu entity:** Task có status/priority/owner/contributor/reviewer/criteria/dependency; agent có runtime/capabilities/config; session có state riêng/output/errors; message có transport state và handoff fields; artifact có origin/context/file state; approval có requester/action/target/scope/decision.
- **Vocabulary UI:** các state riêng phải giữ tên/vai trò; run dùng queued/planning/running/waiting/awaiting approval/blocked/paused/completed/failed/cancelled theo nguồn. Task/session/agent dùng vocabulary tương ứng nhưng không gán state của run cho entity khác.
- **Evidence cue:** mọi success chỉ hiển thị sau acknowledgement/evidence. `sent`, `received`, `saved`, `stopped`, `paused`, `resumed`, `approved`, `completed`, `disconnected`, `estimated`, `unavailable` không được dùng thay nhau.
- **State cue không phụ thuộc màu:** nhãn text, icon có tên/alt, pattern hoặc vị trí trong list; màu chỉ bổ sung. Trạng thái lỗi/approval/disconnect/permission/usage estimate luôn có text.
- **Tải dữ liệu:** loading/partial/empty/complete được phân biệt. Timeline/output/history có giới hạn tải, phân trang hoặc window và nêu phần chưa tải; không hiển thị như lịch sử đầy đủ.
- **Kiểm tra control:** control được enable/disable/kèm lý do theo evidence. Scheduler pause/resume phụ thuộc run state và xác nhận dispatch gate; thiếu evidence thì pending/unknown. Capability runtime không xác minh giữ native session/bước `pause/resume`, `fork` hoặc `instruction` unavailable/unknown; không giả runtime hỗ trợ.
- **Optimistic update:** chỉ update UI cục bộ cho thao tác có thể rollback an toàn; không update trạng thái nghiệp vụ hoặc terminal state trước bằng chứng; persist failure phải rollback, nêu lỗi và giữ entity không chắc chắn.
- **Đồng bộ:** reconnect/sync hiển thị trạng thái rõ. Event dedup theo ID và không lùi state; data cũ được giữ khi reconciliation thiếu thứ tự/evidence.

## 7. Lỗi, tình huống biên, quyền và khôi phục

- **Loading:** hiển thị phần đang tải, entity vẫn unknown, không nhầm loading với empty. Khi timeout, chuyển error/unknown kèm context và next action.
- **Empty:** phân biệt chưa có dữ liệu, chưa tải, bị lọc ẩn P1 hoặc không đủ quyền. Empty không khẳng định toàn bộ hệ thống thành công.
- **Error:** runtime/tool/storage/connection errors hiển thị type, source, timestamp, context, next action; user action required/retryable/terminal được phân loại theo evidence.
- **Disconnected:** giữ snapshot gần nhất, đánh dấu disconnected và thời điểm. Reconnect hiển thị syncing rồi connected/synced chỉ khi reconciliation evidence có.
- **Permission denied:** hiển thị đối tượng/target/scope không được phép; không mở artifact/session/action nhạy cảm; approval hoặc thay đổi scope phải là thao tác mới theo MOD-09.
- **Reconnect:** event replay không tạo bản ghi trùng; event cũ không rollback state mới. Thiếu ordering/evidence đánh dấu out of sync/unknown và yêu cầu reconcile.
- **Optimistic rollback:** thay đổi chưa lưu không được báo completed/saved; rollback giữ source/audit của thất bại. Lỗi persistence không cho approval/action tiếp tục nếu approval chưa lưu xác nhận.
- **Rollback recovery:** sau restart, hiển thị state bền vững cuối biết cùng timestamp; chỉ safe auto-resume nếu evidence xác định an toàn. Bước destructive, approval pending hoặc state unknown cần quyết định người dùng.
- **Destructive/out-of-workspace:** UI luôn hiển thị action/target/scope/hậu quả và yêu cầu approval; approval không áp dụng cho target/action/scope khác.
- **Notification/artifact broken link:** giữ metadata và thông báo missing/moved/inaccessible; không điều hướng đến path hoặc context không xác minh.
- **Keyboard/accessibility P0:** control P0 phải có tên và thể hiện được qua điều hướng bàn phím; focus/selection không chỉ màu; status có text. Hướng dẫn, validation và confirmation đọc được theo ngữ cảnh. Advanced shortcut là P1.

## 8. Tiêu chí nghiệm thu

```gherkin
Given UI-001: người dùng mở ứng dụng lần đầu
When họ xem điều hướng chính
Then UI cung cấp đường tới Overview, Projects, Tasks, Agents, Sessions, Runs, Skills/Tools, Usage và Settings; capability P1 hoặc chưa xác minh được nhãn không khả dụng

Given UI-002: người dùng xem run đang chạy
When run có mục tiêu, plan/snapshot, task/agent, timeline và control khả dụng
Then Run Center hiển thị chúng cùng trạng thái riêng có evidence và không suy ra completed từ terminal text

Given UI-003: canvas/timeline có agent, task, message và session liên quan
When người dùng xem quan hệ
Then node/message/session được phân biệt bằng nhãn/liên kết/văn bản và người dùng có thể drill-down mà không cần màu

Given UI-004: run gặp lỗi, cần approval, mất kết nối hoặc dùng usage estimated
When người dùng xem trạng thái
Then UI hiển thị nhãn văn bản tương ứng, cùng source/time/context hoặc giới hạn dữ liệu; không hiển thị success không có evidence

Given UI-005: người dùng yêu cầu xóa hoặc sửa tài nguyên outside granted workspace
When UI chuẩn bị xác nhận
Then UI nêu action, target, scope và hậu quả đã biết và dừng đến approval; không thực thi trước quyết định

Given UI-006: người dùng cần tìm kiếm/lọc lịch sử P1 hoặc điều hướng tới ngữ cảnh liên quan
When tính năng P1 được triển khai
Then kết quả dẫn tới run/event/task/session/artifact/approval nguồn có thể xác minh
And khi P1 chưa triển khai, UI không coi search/history là điều kiện nghiệm thu MVP

Given UI-007: một thay đổi UI được áp dụng trước khi lưu
When persistence thất bại
Then UI rollback hoặc nêu lỗi lưu; state không được giữ completed/saved và liên kết entity không thay thành success

Given UI-008: P1 light/dark hoặc theme hệ điều hành chưa được triển khai
When người dùng xem điều hướng cốt lõi
Then UI không coi theme là điều kiện MVP và không phát biểu trình bày theme khi không có bằng chứng capability

Given run/session/task có evidence khác nhau
When người dùng drill-down từng thực thể
Then UI hiển thị state riêng của run, session, task, agent và không gán completed của entity này cho entity khác
```

Mỗi tiêu chí trên phải quan sát được qua giao diện hoặc kịch bản usability không phụ thuộc framework/pixel layout.

## 9. Phụ thuộc và quyết định để lại

- Phụ thuộc tích hợp: MOD-01–MOD-14 cung cấp entity/capability/evidence; MOD-16 cung cấp persistence/recovery/reconnect; MOD-08 cung cấp timeline và realtime; MOD-09 cung cấp approval/quyền.
- P0: điều hướng cốt lõi, Run Center/Canvas overview, drill-down, control/evidence, states, rollback, destructive confirmation và accessibility status cues.
- P1: FR-040 search/filter/history; advanced keyboard shortcut; light/dark/theme; không thuộc acceptance MVP.
- Không hứa visual workflow editor/dynamic orchestration P1, detailed permission/autonomy P1, usage grouping/budget P1, artifact version/diff P1, memory P1 hoặc MCP/skill P1 trong điều hướng MVP.
- Cách bố trí màn hình, component library, shortcut cụ thể, giới hạn window/pagination và retention để lại cho plan; không thay đổi FR hoặc cam kết công nghệ/capability runtime.
