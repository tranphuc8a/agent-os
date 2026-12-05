# ADR 0013 — Adapter session Claude Code thật và lệnh `runtime.verifyCapabilities`

Trạng thái: chấp nhận (P2-B3b), bổ sung sau review an ninh độc lập (P2-C3, xem cuối tệp). Liên quan: ADR 0009, ADR 0010, ADR 0012.

## Bối cảnh
MOD-05 cần một `SessionRuntimePort` thật cho Claude Code; MOD-01 cần cách để người dùng chuyển capability start/output/stop của runtime thật sang `supported` bằng bằng chứng đã verify, không thể suy ra từ probe.

## Quyết định
1. `ClaudeSessionRuntime` chạy `claude -p --input-format stream-json --output-format stream-json` qua lớp process B2a (không shell, env allow-list, cây tiến trình dừng có bằng chứng). Container chọn port theo `runtime.kind`: claude-code dùng driver này; gemini-cli/antigravity-cli trả `SESSION_RUNTIME_NOT_READY`. Fake vẫn tiêm được qua `createContainer(..., { sessions: { port } })`.
2. Cô lập mặc định `safe-mode`: tắt hook, MCP, skill, plugin của người dùng nhưng giữ đăng nhập. Đã kiểm bằng hai phiên thật (xem tiến độ): `safe-mode` vẫn đăng nhập được; `none` nạp thêm 22 MCP, ~225 skill và hook của `~/.claude`. Phiên tương tác dùng `permissionMode=dontAsk`.
3. Biến môi trường chỉ theo allow-list; `ANTHROPIC_API_KEY` và token không được chuyển. Người dùng đăng nhập qua tài khoản/thư mục cấu hình của CLI; dùng API key nằm ngoài MVP.
4. Claude CLI không phát `system/init` cho tới khi nhận tin nhắn user đầu tiên. Vì vậy phiên bắt đầu không có prompt chỉ có bằng chứng `spawn`; bằng chứng `init` có khi có prompt đầu.
5. `runtime.verifyCapabilities` (payload strict `{runtimeId, acknowledgeCost: true}`) dùng bước `prepare` bất đồng bộ (ADR 0010): probe trước (login phải hợp lệ), rồi một phiên tối thiểu trong thư mục mkdtemp (model haiku, `--max-budget-usd 0.05`, prompt cố định, trần ~90 giây). Chỉ ghi `supported` cho capability quan sát được, nguồn bằng chứng `runtime.verify`; không bao giờ ghi `unsupported`. Một lần kiểm chứng mỗi runtime tại một thời điểm (409 `RUNTIME_VERIFICATION_IN_PROGRESS`; retry cùng commandId nhập vào lần đang chạy); replay commandId không chạy lại.

## Hệ quả
- `prepare` có tác dụng phụ tốn tiền; nếu handler lỗi sau khi phiên trả phí đã chạy thì kết quả mất (chấp nhận, hiếm).
- Phiên thật để lại tệp session trong `~/.claude/projects`.
- Gemini/Antigravity chưa có driver; Windows chưa được kiểm chứng.

## Bổ sung P2-C3: ranh giới thực thi và vòng đời tiến trình (sau review an ninh)

### Danh tính file chạy (H2, H3)
1. Allow-list hai tầng. Tầng một trên đường dẫn người dùng nhập (tên file đúng CLI, tuyệt đối, không dấu `/` hay `\` cuối, không NUL). Tầng hai trên realpath: tên file thật vẫn phải qua allow-list; riêng khi đường dẫn là symlink, đích cũng được chấp nhận nếu nằm trong cây cài đặt chuẩn (regex trong `executablePolicy.ts`: `.../claude/versions/<semver>` của trình cài native, hoặc script JS dưới `node_modules/@anthropic-ai/claude-code/`; tương tự cho gemini). Lý do: bản cài thật có `~/.local/bin/claude -> .../versions/2.1.332` (ELF đặt tên theo phiên bản), nên cấm mọi symlink sẽ làm hỏng cài đặt chuẩn; còn symlink tới `sh`, `bash`, hay file bất kỳ bị từ chối với `RUNTIME_PATH_NOT_ALLOWED`. Đã thử trên layout cài thật của máy này.
2. Một đường dẫn chuẩn tắc duy nhất: chuẩn hóa từ vựng (bỏ `..`, `.`, dấu phân cách thừa) rồi realpath thư mục cha; chuỗi này vừa lưu vào `executablePath` vừa là khóa `pathKey`. Tiến trình luôn được spawn bằng realpath, không bằng link.
3. Windows: chỉ nhận `X:\...` hoặc `X:/...`; mọi tiền tố UNC/thiết bị (`\\server\...`, `\\?\`, `\\.\`, `//...`) và dấu phân cách cuối đều bị từ chối. Chỉ kiểm chứng bằng test giả lập, chưa chạy trên Windows thật.
4. Ghim danh tính `dev:ino:size:mtimeNs` của realpath, lưu ở `runtimes.executable_identity` (migration 10, chỉ `ALTER TABLE ADD COLUMN`, cột NULL). Register/discover/probe ghi pin; mọi lần spawn (probe, version, session, verify) so lại pin ngay trước `spawn`. Khác pin hoặc pin NULL (dòng cũ) thì từ chối đóng (`RUNTIME_REPROBE_REQUIRED`) cho tới khi probe lại. Migration 9 trong nhánh này chỉ là chỗ giữ cho bản sửa C2: khi gộp phải bỏ commit giữ chỗ và dùng migration 9 thật của C2; migration 10 phụ thuộc runner yêu cầu số liên tục.
5. Lời nói thẳng: đây là kiểm tra danh tính (đúng file đã được probe), không phải kiểm tra nội dung. Không có chữ ký hay băm nội dung.

### Rủi ro còn lại (chấp nhận)
- Một binary giả đặt tên đúng (`claude`) ở đường dẫn người dùng tự đăng ký vẫn được chạy và có thể tự trả lời probe/verify như thật; người dùng là chủ máy và tự đăng ký đường dẫn, nên không xem là lỗ hổng leo quyền.
- Bằng chứng capability đã ghi không bị vô hiệu khi binary đổi; chỉ lần spawn kế tiếp bị chặn đến khi probe lại (probe với danh tính mới đặt lại trạng thái runtime). Việc xóa evidence cũ khi binary đổi chưa làm.
- Có khoảng TOCTOU giữa so pin và `execve` (thu hẹp, không loại bỏ); symlink của thư mục cha đổi sau khi so pin cũng nằm trong khoảng này. Hai file cùng dev/ino/size/mtime là cùng file.
- `ClaudeSessionRuntime` giờ spawn realpath thay vì link; chưa chạy thử với `claude` thật trong C3 (không tốn tiền/mạng); cần demo xác nhận.

### Dừng cây tiến trình (H1, M3)
- Bằng chứng dừng nay ghi `coverage`: `process_group` (macOS/Windows và khi không quét được) hoặc `process_group_and_descendants` (Linux, quét `/proc`: BFS theo ppid cộng cùng sid, so start time để không nhầm pid tái sử dụng, zombie tính là đã chết). Con cháu tách nhóm (`setsid`) bị gửi tín hiệu riêng; `confirmedDead` và `verified` chỉ đúng khi cả nhóm và con cháu đã chết. Evidence chỉ chứa số lượng, không chứa lệnh hay đường dẫn.
- Giới hạn: tiến trình đã mồ côi/đổi cha trước lúc quét có thể bị sót; macOS/Windows không có quét con cháu (chỉ `taskkill /T` trên Windows); ghi chú ở verifier nói rõ phạm vi, không khẳng định "dọn sạch".
- Tắt backend: `ClaudeSessionRuntime` đăng ký entry ngay lúc spawn (cờ `starting`, start có thể hủy), kiểm `closing` sau spawn và sau init; `stopProcesses()` chạy song song với `app.close()`, hạn chót `SHUTDOWN_DEADLINE_MS = 8000`; `process.on("exit")` gọi `killAllSync()` cho những gì còn sót. Orphan khi backend bị SIGKILL/crash vẫn thuộc MOD-16.

### Khác (M1, M2, M4, L1, L2, L8)
- `runFixedCommand`: nhóm tiến trình riêng, kết thúc theo exit cộng thời gian xả pipe (không treo khi cháu giữ pipe), registry pid để dọn khi tắt, kiểm pin trước spawn; probe chạy trong thư mục tạm.
- `parseGenericVersion` chỉ quét 200 ký tự đầu của dòng đầu (hết ReDoS).
- Dòng JSON lồng sâu: quét độ sâu (`MAX_JSON_NESTING = 32`) trước `JSON.parse` và trả `too_deeply_nested`; trần dòng 256 KB (đủ cho một sự kiện stream-json bình thường, đủ nhỏ để một dòng không chặn event loop); mỗi lát xử lý tối đa 20 ms rồi nhường bằng `setImmediate`; `LineSplitter` gộp chunk nhỏ.
- L1: `LineSplitter` gộp chunk nhỏ khi quá nhiều mảnh; L2: probe chạy trong thư mục `mkdtemp` riêng (0700) rồi dọn; L8: cờ lỗi xác thực của parser reset theo từng `result`, không làm nhiễm `api_error` về sau. `workspaceRoot` được kiểm là thật sự tới `confirmWorkingDirectory` trong `session.start` (có test).

## Chấp nhận / nợ
- L3: `RUNTIME_PATH_NOT_FOUND` vs `NOT_ALLOWED` là oracle cho biết file có tồn tại không; chỉ chủ phiên (đã đăng nhập, loopback) thấy; chấp nhận.
- L4: `runtime.verifyCapabilities` chưa có cooldown; mỗi commandId mới chạy một phiên trả phí tối đa 0,05 USD. Đề xuất cooldown sau, owner quyết.
- L5: phiên thật chưa có ngân sách mặc định `--max-budget-usd` / `--max-turns`; nêu để owner quyết.
- L6: cách ly phụ thuộc hành vi CLI (`dontAsk`, `--safe-mode`, `--strict-mcp-config`); chưa kiểm chứng `--safe-mode` có nạp `.claude/settings.json` của project hay không; khuyến nghị kiểm chứng thật một lần và cân nhắc sandbox OS sau.
- L7: `readProcessCwd` chỉ có trên Linux và fail-open ở nơi khác (không xác nhận được thì không chặn).
- L9, L10, L11: do reviewer liệt kê ở mức thấp; ghi nhận, không đổi hành vi trong C3.
- INFO: token bootstrap truyền qua biến môi trường (cùng uid có thể đọc `/proc/<pid>/environ` trong khe khởi động) được chấp nhận; orphan sau crash/SIGKILL của backend thuộc MOD-16.
