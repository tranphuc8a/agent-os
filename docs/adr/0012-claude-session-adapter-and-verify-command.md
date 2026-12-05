# ADR 0012 — Adapter session Claude Code thật và lệnh `runtime.verifyCapabilities`

Trạng thái: chấp nhận (P2-B3b). Liên quan: ADR 0009, ADR 0010.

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
