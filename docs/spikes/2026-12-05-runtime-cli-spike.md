# Spike 2026-12-05 — RuntimeAdapter: Claude Code CLI, Gemini CLI, kiểm soát process (Linux/Windows)

Mục đích: cung cấp dữ kiện cho kiến trúc `RuntimeAdapter` (`discover/probe/getCapabilities/startSession/streamOutput/stopSession`; P0 capability `start/output/stop`) theo `docs/design/modules/01-runtime-manager.md` và `05-session-terminal.md`. Backend Node.js spawn CLI **không qua shell**.

Quy ước: **[V]** = đã kiểm chứng bằng thực nghiệm trong spike này; **[D]** = có trong tài liệu, chưa kiểm chứng ở đây (*chưa kiểm chứng*); **[?]** = unknown. Môi trường: Linux, Node v22.22.1, Claude Code 2.1.332. Gemini CLI **không cài** nên mọi thứ về nó là [D]/[?]. Script thí nghiệm nằm ngoài repo (scratchpad), không có file nào của repo bị sửa.

## 0. Tóm tắt điều architects cần biết

1. Claude Code: detect bằng `claude --version` (in `2.1.332 (Claude Code)`, 35 ms, exit 0, không gọi mạng) và `claude auth status` (JSON, exit 1 khi chưa đăng nhập). Chạy headless bằng `-p --input-format stream-json --output-format stream-json --verbose` hoạt động hoàn toàn qua pipe, **không cần PTY** [V].
2. Token/cost "reported" có sẵn ở event cuối `type:"result"`: `total_cost_usd`, `usage.{input_tokens,output_tokens,cache_creation_input_tokens,cache_read_input_tokens}`, `modelUsage.<model>.{inputTokens,outputTokens,costUSD,...}` [V].
3. Lỗi auth **không** làm crash/ném lỗi stderr: CLI vẫn phát `system/init` + một `assistant` giả (`error:"authentication_failed"`) + `result` với `is_error:true`, `terminal_reason:"api_error"`, process exit 1 [V]. Adapter phải đọc stream, không chỉ exit code.
3b. Dừng: `SIGTERM` vào Claude -> exit code 143 (không phải signal), `SIGINT` -> exit 0 [V]. Claude sinh process con (MCP server, hook) nên cần kill cả process group.
4. Linux: `spawn(..., {detached:true})` + `process.kill(-pid,'SIGTERM')` rồi `SIGKILL` sau grace diệt toàn bộ cây (cả cháu ngoan cố bỏ qua SIGTERM) [V]; không dùng group thì cháu mồ côi, còn sống [V].
5. Windows: toàn bộ là [D]. `.cmd` shim spawn không shell sẽ `EINVAL` (CVE-2024-27980). Phải resolve `claude.exe` thật (native installer) hoặc `node + cli.js` của bản npm; kill cây bằng `taskkill /PID <pid> /T /F`.
6. **Gemini CLI: thay đổi lớn (nguồn Google)**: từ **2026-06-18** Gemini CLI ngừng phục vụ đăng nhập Google miễn phí và Google AI Pro/Ultra; chuyển sang **Antigravity CLI (`agy`)**. Gemini CLI còn lại cho Code Assist Standard/Enterprise và **API key trả phí**. Free AI Studio API key: tài liệu quota vẫn ghi 250 req/ngày, chỉ Flash, nhưng Google không xác nhận rõ còn hoạt động -> [?].
7. Chủ dự án không có gói Gemini trả phí => Gemini adapter ở P0 nên coi là "không kiểm chứng được" cho tới khi có bằng chứng cài + chạy thật; thiết kế hiện tại ("Gemini not installed -> not-installed evidence, no success") đã khớp.
8. PTY không cần cho P0 start/output/stop với cả hai runtime (headless có JSON streaming). PTY chỉ cần nếu product hứa terminal tương tác (TUI) — đề xuất P1.

## 1. Claude Code CLI (v2.1.332)

### 1.1 Cài đặt, detect, version
- Binary là ELF native: `~/.local/bin/claude` -> symlink `~/.local/share/claude/versions/2.1.332` [V]. Không có shim Node trên Linux của máy này.
- `claude --version` -> stdout `2.1.332 (Claude Code)`, exit 0, ~35 ms [V]. `--version --output-format json` vẫn in text (không có dạng JSON) [V] -> parse bằng regex `^(\d+\.\d+\.\d+)`.
- `claude auth status` (mặc định `--json`, có `--text`): exit **0** + `"loggedIn": true` khi đã login; exit **1** + `"loggedIn": false, "authMethod":"none"` khi chưa [V; chưa-login được mô phỏng bằng `CLAUDE_CONFIG_DIR` trỏ thư mục rỗng, không logout tài khoản thật]. Các key quan sát: `loggedIn, authMethod, apiProvider, loginExpiresAt, configDirectory, projectsDirectory, subscriptionType`. Output còn chứa email/orgId -> **adapter phải lọc, không lưu/log nguyên văn**.
- `RuntimeProbe.authenticationState`: map `loggedIn:true` -> `valid` (kiểm tra thêm `loginExpiresAt` -> `expired`); `loggedIn:false` -> `required`; lỗi/timeout -> `unknown`. Việc `auth status` chỉ đọc local, **không chứng minh** token còn dùng được ở server (chưa kiểm chứng; chỉ lần chạy thật mới chứng minh).
- Cờ `ANTHROPIC_API_KEY` / Bedrock / Vertex cũng là cách xác thực khác ([D] theo `--help`; init phát `apiKeySource`: quan sát `"none"` khi dùng OAuth login).

### 1.2 Headless / non-interactive
Lệnh đã chạy thật (2 lần, haiku, prompt "reply with the word ok", ~$0.004–0.005 mỗi lần):
```
claude -p "reply with the word ok" --output-format stream-json --verbose --include-partial-messages \
  --model haiku --system-prompt "You are a terse test bot." --tools "" --permission-mode dontAsk \
  --session-id <uuid> --max-budget-usd 0.2          # exit 0, ~14 s wall (hook + khởi động)
```
- `-p/--print` bắt buộc cho headless. `--output-format stream-json` **bắt buộc kèm `--verbose`**, nếu không: `Error: When using --print, --output-format=stream-json requires --verbose`, exit 1 [V].
- `--output-format`: `text` (mặc định), `json` (1 object kết quả), `stream-json` (NDJSON) [V/--help]. `--include-partial-messages` thêm `stream_event` (delta text) [V].
- `--input-format stream-json` (chỉ với `-p`): đọc NDJSON từ stdin; **đóng stdin (EOF) -> process kết thúc sạch, exit 0** [V]. Dạng message gửi vào đã dùng: `{"type":"user","message":{"role":"user","content":"..."}}` [V]. Với `--replay-user-messages` CLI phát lại message user ra stdout [V]. Chưa kiểm chứng: gửi nhiều lượt trên một process sống lâu, message dạng content-block (ảnh), và control messages (interrupt...) mà `capabilities` trong event init gợi ý (`interrupt_*_v1`...).
- Không có cờ `--cwd`: working dir = `cwd` của process; thêm thư mục khác bằng `--add-dir`. Init event có `cwd`, `original_cwd`, `additional_directories` [V]. => spawn với option `cwd` là đủ.
- System prompt: `--system-prompt`, `--append-system-prompt` (cũng có `-file` theo `--bare` help) [V cho `--system-prompt`]. Lưu ý `--system-prompt-snapshot on` (mặc định): prompt được ghi lại ở request đầu và **tái dùng nguyên văn khi resume** dù lần chạy sau truyền text khác, đến khi compact [D].
- Permission: `--permission-mode` ∈ `acceptEdits|auto|bypassPermissions|manual|dontAsk|plan` [V/--help; init phản ánh `"permissionMode":"dontAsk"` [V]]. `--allowedTools/--disallowedTools` (list), `--tools ""` (không tool nào, đã dùng [V]) hoặc danh sách built-in tool; `--permission-prompts host|none` (mặc định `host`: yêu cầu host/`--permission-prompt-tool` trả lời; `none` = tự deny) [D]. Nếu adapter dùng mode cần prompt mà không có host handler thì hành vi (treo hay deny) *chưa kiểm chứng* -> P0 dùng `--permission-mode dontAsk|plan` hoặc `--permission-prompts none`.
- `--model <alias|full>`, `--max-budget-usd` (chỉ `-p`), `--effort`, `--json-schema`, `--mcp-config`, `--strict-mcp-config`, `--settings`, `--setting-sources`, `--no-session-persistence` [V/--help].
- **Cách ly cấu hình người dùng**: hook `SessionStart` của user và MCP server của user **đã chạy** trong lần spawn (event `system/hook_started|hook_response`; tree con gồm node/MCP/sh) [V]. Muốn không nhiễm: `--setting-sources`, `--safe-mode`, `--bare` [D]. **`--bare` không đọc OAuth/keychain, chỉ `ANTHROPIC_API_KEY`/`apiKeyHelper`** -> không dùng được với tài khoản đăng nhập subscription (theo `--help`).

### 1.3 Session id / resume
- `--session-id <uuid>`: id được dùng đúng; file transcript tạo ở `~/.claude/projects/<cwd-slug>/<uuid>.jsonl` [V]. Event nào cũng mang `session_id` [V].
- `--resume <id>` (hoặc tên) tiếp tục hội thoại; đã kiểm chứng ngữ cảnh được giữ (hỏi lại "từ nào đã yêu cầu" -> trả `ok`) [V]. `--continue` (gần nhất theo cwd), `--fork-session` (id mới khi resume) [D]. Resume id không tồn tại: exit 1; stderr `No conversation found with session ID: ...` và stdout vẫn có 1 dòng `result` (`subtype:"error_during_execution"`, `is_error:true`, `num_turns:0`) [V].
- Map vào design: `RuntimeSessionHandle.nativeHandleId` = Claude `session_id` (UUID do backend sinh bằng `--session-id`, biết trước khi spawn). "Continue" P0 = spawn mới với `--resume` (mỗi lượt một process) hoặc giữ process sống với stdin stream-json — cả hai khả thi; chọn ở plan.
- `--no-session-persistence` ngăn lưu transcript nên không thể resume (chỉ dùng với `-p`).

### 1.4 Hình dạng event `stream-json` (đã sanitize, từ chạy thật)
Mỗi dòng là một JSON object có `type`. Trình tự quan sát (1 lượt, có `--include-partial-messages`):

| # | `type` / `subtype` | Ghi chú (field chính) |
|---|---|---|
| 1 | `system` / `hook_started` | `hook_id, hook_name:"SessionStart:startup", hook_event, session_id` — chỉ khi user có hook |
| 2 | `system` / `hook_response` | `output, stdout, stderr, exit_code, outcome` — **có thể chứa nội dung hook của user; không persist nguyên văn** |
| 3 | `system` / `init` | `session_id, cwd, model, permissionMode, claude_code_version, apiKeySource, tools[], mcp_servers[], skills[], plugins[], agents[], slash_commands[], capabilities[], output_style, ...` (rất lớn, có đường dẫn cục bộ) |
| 4 | `system` / `status` | `status:"requesting"` |
| 5 | `rate_limit_event` | `rate_limit_info.{status, resetsAt, rateLimitType, utilization, unifiedWindows.{five_hour,seven_day}, overageStatus...}` — thông tin quota tài khoản |
| 6 | `stream_event` | `event.type` ∈ `message_start, content_block_start, content_block_delta (delta.type:"text_delta", delta.text), content_block_stop, message_delta, message_stop`; kèm `ttft_ms` ở `message_start` |
| 7 | `assistant` | `message.{id,model,role,content:[{type:"text",text}],usage}`; `parent_tool_use_id`, `uuid`, `timestamp` |
| 8 | `result` | `subtype:"success"`, `is_error`, `result` (text cuối), `stop_reason`, `terminal_reason:"completed"`, `num_turns`, `duration_ms`, `duration_api_ms`, `total_cost_usd`, `usage`, `modelUsage`, `permission_denials`, `session_id`, `uuid` |

- Mọi event có `uuid` (dùng làm `RuntimeOutputEvent.eventId` để dedupe) và hầu hết có `session_id`. Không có số thứ tự tăng dần do CLI cấp: adapter tự gán `sequence` theo thứ tự đọc.
- **Không kiểm chứng** vì chạy với `--tools ""`: hình dạng `tool_use` (khối trong `assistant.message.content`) / `tool_result` (khối trong message `user`), event yêu cầu permission, và `result.permission_denials[]` khi có từ chối thật.
- `result.subtype` quan sát: `success`; `error_during_execution`. Các subtype khác (vd. `error_max_turns`, `error_max_budget_usd`) *chưa kiểm chứng*.
- Map `RuntimeOutputEvent`: text = `text_delta`/`assistant` text -> `outputType:"stdout"`; `system/init` -> `state:"running"`; `result` -> `state:"stopped"`/`failed` theo `is_error` + `terminal_reason`; stderr -> `"stderr"`; cảnh báo: chuỗi "completed" trong text không phải bằng chứng hoàn thành (khớp design §4 MOD-05) — chỉ `result.terminal_reason` là bằng chứng *của runtime*, vẫn không phải task/run completion.

### 1.5 Usage / token / cost (MOD-12 "reported")
Có trong output, đã trích tên field chính xác từ lần chạy thật [V]:
- `result.total_cost_usd` (vd. `0.0043074`), `result.duration_api_ms`, `result.duration_ms`.
- `result.usage`: `input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens_details.thinking_tokens, server_tool_use.{web_search_requests,web_fetch_requests}, service_tier, cache_creation.{ephemeral_5m_input_tokens,ephemeral_1h_input_tokens}, iterations[], speed`.
- `result.modelUsage["<model>"]`: `inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, thinkingTokens, webSearchRequests, costUSD, contextWindow, maxOutputTokens, costBasis:"list", provider`.
- Cũng có `usage` trong `stream_event.message_start/message_delta` và `assistant.message.usage` (cumulative theo message).
- Lưu ý: `costBasis:"list"` = giá niêm yết, không phải hóa đơn thực của gói subscription. `usage.input_tokens` quan sát = 2 trong khi `modelUsage.inputTokens` = 1173 (hai con số không cùng định nghĩa; cần chọn một nguồn và nêu rõ ở MOD-12) [V quan sát, nguyên nhân *chưa kiểm chứng*]. Run auth-fail: mọi số = 0 và `total_cost_usd:0`.
- Lần resume (run 2): `usage.cache_read_input_tokens=17397`, `total_cost_usd=0.00519997` — token cache có đóng góp lớn; MOD-12 nên lưu riêng 4 loại token.

### 1.6 Exit code, lỗi, auth hỏng
- Thành công: exit 0 [V]. Cờ lạ (`--bogus`): exit 1, stderr `error: unknown option '--bogus'` [V]. Thiếu `--verbose` với stream-json: exit 1, stderr [V]. Resume id sai: exit 1 [V].
- **Chưa đăng nhập** (mô phỏng): `-p` text mode in `Not logged in · Please run /login` ra stdout, exit 1 [V]; `json` mode: object `result` với `is_error:true, result:"Not logged in · Please run /login"` [V]; `stream-json`: `system/init` (`apiKeySource:"none"`) -> `assistant` (`model:"<synthetic>"`, text `Not logged in · Please run /login`, `error:"authentication_failed"`, `is_api_error_message:true`) -> `result` (`is_error:true`, `terminal_reason:"api_error"`, `api_error_status:null`, `usage` toàn 0), exit 1; **stderr rỗng** [V]. Adapter nên phát hiện qua `assistant.error == "authentication_failed"` và/hoặc probe trước bằng `claude auth status`, map -> `RUNTIME_AUTH_REQUIRED`.
- Token hết hạn giữa chừng (`authentication_expired`?), 429/quota, mạng đứt: *chưa kiểm chứng*; `rate_limit_event` cho thấy trạng thái quota (`allowed`, `allowed_warning`; giá trị bị từ chối *chưa kiểm chứng*).
- Dừng bằng signal (spawn `detached`, stdin pipe mở, chưa gửi prompt) [V]: `SIGTERM` -> exit **143** (`code:143, signal:null` — CLI tự bắt SIGTERM rồi thoát); `SIGINT` -> exit **0**. SIGTERM vào riêng pid hay cả group đều dọn được cây hôm đó. Cây con quan sát: `claude` -> `node` (MCP) -> ..., và một lần `sh -> caveman-proxy -> node` do hook của user (nằm group khác do hook tự `setsid`; sau kill không còn tiến trình mồ côi của lần chạy đó, nhưng một process tự `setsid` về nguyên tắc thoát khỏi group kill [D]). Sau thí nghiệm đã kiểm tra `ps`: không còn process của spike.
- Tốc độ: khởi động tới event đầu ~vài giây khi có hook/MCP; `-p` một lượt tốn ~14 s wall ở máy này (phần lớn do hook/MCP của user; ttft_ms 1153–4846).

## 2. Kiểm soát process

### 2.1 Linux — đã kiểm chứng (Node v22.22.1; script `scratchpad/spike/pgkill.js`)
`spawn(process.execPath,[script],{detached:true, stdio:['ignore','pipe','inherit'], shell:false})`; child tạo một cháu (`setInterval`). Số liệu từ `/proc/<pid>/stat`:

- **Đối chứng (không detached, chỉ `child.kill('SIGTERM')`)**: sau 500 ms child chết, **cháu còn sống**, `ppid=2043` (init/systemd user, mồ côi) -> kill pid đơn lẻ không đủ [V].
- **detached + group SIGTERM** (cây hợp tác): trước: child `pid=928668 pgid=928668 sid=928668`, cháu `pid=928711 ppid=928668 pgid=928668` (cùng group, group leader = child; khác pgid của parent 928328). Sau `process.kill(-child.pid,'SIGTERM')`: `exit {code:null, sig:"SIGTERM"}`, cả hai `GONE` sau 13 ms [V].
- **Cây ngoan cố** (child và cháu đều `process.on('SIGTERM',()=>{})`): trước `pid=928789 / 928835`, cùng `pgid=928789`. Sau group SIGTERM + 2 s: **cả hai còn sống**; sau `process.kill(-pid,'SIGKILL')`: `exit {code:null, sig:"SIGKILL"}`, cả hai `GONE`; tổng 2218 ms [V].
- Kết luận: mẫu `detached:true` -> kill `-pid` SIGTERM -> chờ grace (đề xuất 3–5 s, cấu hình) -> `-pid` SIGKILL là đúng trên Linux. Lưu ý: nhớ `await` sự kiện `exit` (không chỉ `close`), kiểm tra tồn tại bằng `process.kill(pid,0)` có thể nhầm với zombie nếu chưa reap (script đã xử lý bằng `/proc/<pid>/stat` state `Z`). `ESRCH` khi group đã hết là bình thường -> coi là đã dừng. **Không** `unref()` child nếu cần giữ stdout. Với `detached:true`, nếu parent chết đột ngột (crash), child vẫn chạy (không theo parent) -> cần cơ chế recovery khi restart (MOD-16: ghi pid/pgid + thời điểm bắt đầu, kiểm tra lại khi khởi động) — *chưa kiểm chứng* ở spike.
- Giới hạn: process con tự `setsid`/double-fork thoát group kill; cần cgroups/`prctl` để bắt hết — ngoài phạm vi P0 [D].

### 2.2 Windows — chỉ tài liệu (*chưa kiểm chứng*, không có máy Windows)
- `detached: true` trên Windows: child có console riêng và có thể sống sau parent; **không** tạo process group kiểu POSIX [Node docs: nodejs.org/api/child_process.html]. `process.kill(-pid)` không có nghĩa trên Windows.
- `subprocess.kill()` trên Windows: `SIGKILL/SIGTERM/SIGINT/SIGQUIT` đều kết thúc cưỡng bức và đột ngột (trích đoạn tài liệu bị cắt khi đọc; **không có grace** -> không có bước "SIGTERM mềm") [D]. Claude đóng gói `-p` có thể được dừng nhẹ bằng đóng stdin (EOF) trên mọi OS — đã [V] trên Linux, nên dùng như bước 1 "graceful stop" cho cả Windows (*chưa kiểm chứng* trên Windows).
- Diệt cả cây: `taskkill /PID <pid> /T /F` (`/T` kết thúc process và mọi process con do nó khởi tạo, `/F` cưỡng bức) [Microsoft Learn, taskkill]. Gọi bằng `execFile('taskkill',['/PID',String(pid),'/T','/F'],{windowsHide:true})` không qua shell. Hạn chế: dựa vào quan hệ cha-con tại thời điểm chạy; con đã mồ côi (cha chết trước) không bị bắt [D]. Phương án mạnh hơn: **Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) — Node thuần không có API, cần native addon hoặc helper (vd. đặt claude trong job qua một launcher nhỏ); ngoài P0, *chưa kiểm chứng*.
- `windowsHide:true` để tránh bật cửa sổ console; `windowsVerbatimArguments` mặc định `false` (Node tự quote argv) [Node docs].
- **CVE-2024-27980**: từ các bản vá tháng 4/2024, `child_process.spawn/spawnSync` một file `.bat`/`.cmd` **mà không đặt `shell`** sẽ lỗi `EINVAL` (Node security advisory "April 2024 Security Releases 2"; các số bản vá 18.20.2 / 20.12.2 / 21.7.3 theo yêu cầu spike nhưng **trang advisory đọc được không liệt kê số bản** -> *chưa kiểm chứng* số chính xác). Node 22 (dự án) đã có bản vá. Cách vượt đã bị khuyến cáo chống: `shell:true` (DEP0190 deprecate, và là con đường chèn lệnh với argv không tin cậy — vi phạm design "MOD-05 không có shell execution interface").
- **Resolve executable thật cho CLI cài bằng npm** (khuyến nghị cho adapter; *chưa kiểm chứng* trên Windows):
  1. Ưu tiên bản **native**: Claude Code native installer đặt `%USERPROFILE%\.local\bin\claude.exe` (theo tài liệu/issue) -> spawn trực tiếp file `.exe` được, không cần shell.
  2. Bản npm global tạo `claude.cmd` (shim) trong thư mục npm prefix. Không spawn `.cmd`. Thay vào đó: đọc `.cmd` hoặc dùng `<prefix>\node_modules\@anthropic-ai\claude-code\...` để tìm entry JS/exe thật rồi `spawn(process.execPath,[entryJs, ...args])`. Có báo cáo bản npm cũng kéo binary native theo platform package (lỗi "native binary not installed" nếu npm bỏ qua optional deps/postinstall) -> entry thật có thể là `.exe` trong package nền tảng. Cần tìm hiểu cấu trúc thực tế khi có máy Windows.
  3. Gemini CLI (npm `@google/gemini-cli`) là gói Node thuần: shim `gemini.cmd` -> spawn `process.execPath` với `…\node_modules\@google\gemini-cli\<bin js>` (đường dẫn bin lấy từ `package.json#bin`) [D, *chưa kiểm chứng*].
  4. Dò tìm: tự duyệt `PATH` + `PATHEXT` (không dùng `where` qua shell), ưu tiên `.exe`; nếu chỉ thấy `.cmd`/`.bat` thì trả `RuntimeProbe.lifecycle="error"` kèm hướng dẫn, thay vì spawn.
  5. `claude.exe` trên Windows cần Git for Windows (bash) hoặc PowerShell cho tool Bash; biến `CLAUDE_CODE_GIT_BASH_PATH` [D, theo kết quả tìm kiếm tài liệu cài đặt/troubleshoot] — ảnh hưởng probe/readiness.
- Đường dẫn Windows có khoảng trắng: dùng `args` mảng, không ghép chuỗi; không có shell nên không cần quote thủ công (Node quote theo quy tắc `CommandLineToArgvW`).

## 3. Gemini CLI (không cài; nghiên cứu tài liệu, ngày tra cứu 2026-12-05)

### 3.1 Gói, cài đặt
- npm: `@google/gemini-cli`. Lệnh: `npm install -g @google/gemini-cli`, hoặc `npx @google/gemini-cli`; Homebrew `brew install gemini-cli`; kênh `@latest` (stable), `@preview` (hàng tuần), `@nightly` [README: raw.githubusercontent.com/google-gemini/gemini-cli/main/README.md]. Yêu cầu Node: README không nêu (*chưa kiểm chứng*). Binary: `gemini`.

### 3.2 Headless
- `-p/--prompt "..."` chạy một prompt không tương tác; headless cũng tự kích hoạt khi chạy môi trường non-TTY. `--output-format json` (object `{response, stats, error?}`) hoặc `--output-format stream-json` (JSONL) [geminicli.com/docs/cli/headless]. `-m <model>`, `--include-directories` [README].
- Event stream-json (tài liệu chỉ mô tả mức loại): `init` (session id, model), `message`, `tool_use`, `tool_result`, `error`, `result` (thống kê tổng + token per-model). **Tên field cụ thể không có trong tài liệu đọc được** -> *chưa kiểm chứng*, bắt buộc chạy thật hoặc đọc mã nguồn trước khi viết parser.
- Exit code theo tài liệu: `0` OK, `1` lỗi chung/API, `42` lỗi input, `53` vượt turn limit.
- Resume: `-r` theo bài hướng dẫn Daytona (bên thứ ba) — *chưa kiểm chứng* cú pháp. Cờ working dir, system prompt, allowed tools, approval mode (`--yolo` thấy trong ví dụ Daytona): *chưa kiểm chứng* chính thức.
- Usage/token: có ở `stats` (json) và `result` (stream-json) theo tài liệu; tên field *chưa kiểm chứng*.

### 3.3 Xác thực
README liệt kê: (1) đăng nhập Google OAuth (chạy `gemini`; org dùng thêm `GOOGLE_CLOUD_PROJECT`), (2) `GEMINI_API_KEY` (AI Studio), (3) Vertex AI: `GOOGLE_API_KEY` + `GOOGLE_GENAI_USE_VERTEXAI=true`. Cách `gemini` báo thiếu auth ở headless (exit code/format) *chưa kiểm chứng*.

### 3.4 Dùng miễn phí — kết luận cho chủ dự án (không có gói trả phí)
Dòng thời gian từ nguồn chính thức:
- **2026-05-19**: thông báo của maintainer trong GitHub Discussion #27274: "On June 18, 2026, Gemini CLI will stop serving requests for Google AI Pro and Ultra, as well as those using it free of charge." Người dùng này chuyển sang **Antigravity CLI**. Doanh nghiệp (Code Assist Standard/Enterprise) giữ nguyên hỗ trợ; Gemini CLI vẫn truy cập được "via paid Gemini and Gemini Enterprise Agent Platform API keys". Repo vẫn Apache 2.0. (https://github.com/google-gemini/gemini-cli/discussions/27274)
- Trang chính thức https://geminicli.com/plans/ và https://geminicli.com/docs/cli/tutorials/automation/ (đọc 2026-12-05): "Unpaid tier and Google One users: Gemini CLI was replaced by Antigravity CLI on June 18th, 2026."; README cũng nêu "Free individual access and Google AI Pro / Ultra (Google One) moved to Antigravity CLI on June 18, 2026."
- => **Đăng nhập Google miễn phí (trước đây 1,000 req/ngày) ĐÃ HẾT hiệu lực với Gemini CLI.** Các con số 1,000/1,500/2,000 req/ngày còn xuất hiện ở https://geminicli.com/docs/resources/quota-and-pricing.md (trang không có ngày/phiên bản, không nhắc Antigravity, nên *lỗi thời so với thông báo trên*).
- **Free AI Studio API key + Gemini CLI**: trang quota (không ngày) vẫn ghi "Gemini API key (unpaid): 250 requests/user/day, Flash model only"; nhưng thông báo 2026-05-19 chỉ nhắc API key *trả phí*, `geminicli.com/plans` liệt kê AI Studio API key là phương thức hỗ trợ nhưng không nói rõ free tier. Bài viết bên thứ ba (ofox/dev.to, ngày "Jul 7", năm suy ra 2026) nói free key còn cho Flash/Flash-Lite nhưng "best-effort", và Google không còn in số RPM/RPD cụ thể; và cho rằng Standard key không hạn chế bị từ chối từ 2026-06-19, Standard key bị loại hoàn toàn từ tháng 9/2026 (**chỉ một nguồn, mâu thuẫn nội bộ -> không dựa vào**). Trang https://aistudio.google.com/docs/rate-limits (không ngày) không liệt kê hạn mức free cho model text thông thường, chỉ nói quota RPD reset lúc nửa đêm giờ Pacific, tính **theo project**. => **Tình trạng: [?] — phải thử thật bằng một key từ AI Studio (không cần thẻ) trước khi cam kết.**
- **Antigravity CLI (`agy`)** là đường miễn phí hiện tại cho người dùng cá nhân (Google account), lệnh `agy`. Tài liệu chính thức https://antigravity.google/docs/cli/headless.md:
  - Cờ: `-p/--print/--prompt`, `--output-format text|json|stream-json`, `--input-format text|stream-json` (cần `--output-format stream-json`), `--json-schema`, `-c/--continue`, `--conversation <id>`, `--dangerously-skip-permissions`, `--print-timeout` (mặc định `0s` = không giới hạn), `--sandbox`, `--model`, `--effort`, `--agent`, `--mode`.
  - Event `stream-json`: dòng có field `event` ∈ `init` (`cwd, tools, permission_mode, model?...`), `step_update` (`conversation_id, step_index, state, step_type, tool_name, text_delta, duration_seconds, usage, tool_info, subagent_info`), `result`.
  - Usage: `usage.{input_tokens, output_tokens, thinking_tokens, cache_read_tokens, total_tokens}`; envelope `conversation_id, status, response, error, duration_seconds, num_turns`.
  - Exit code: `0` thành công (kể cả quyền bị soft-deny và stream đóng sạch), `1` lỗi chạy, `2` gửi `control_request`/slash command qua stdin. Không có TTY cũng được; chưa auth ở môi trường non-interactive -> thoát với lỗi `authentication required`, không treo.
  - Auth: dùng credentials cache từ một phiên `agy` tương tác trước đó (đăng nhập tương tác lần đầu: **người dùng phải làm**, adapter không tự đăng nhập).
  - Lỗi non-TTY đã biết: issue https://github.com/google-antigravity/antigravity-cli/issues/76 (mở 2026-05-21, đóng 2026-07-12): `agy -p` với stdout pipe không in gì, exit 0 (v1.0.0–1.0.16); `-p` treo nếu stdin là pipe mở; **sửa trong v1.1.1** (không đọc stdin khi prompt đưa bằng cờ; lỗi server giờ ra stderr + exit khác 0). Chưa có xác nhận độc lập sau 1.1.1.
  - Hạn mức free: không có số chính thức trong trang đọc được; một blog bên thứ ba nói ~20 request agent/ngày (**một nguồn, chưa kiểm chứng**). Headless dùng chung pool quota với tương tác (câu trả lời diễn đàn, không rõ là nhân viên Google).
  - Điều khoản tự động hóa: trả lời diễn đàn (ngày 2026-09-17, không phải xác nhận chính thức của Google) nói spawn binary `agy` nguyên bản ở chế độ headless không vi phạm điều khoản miễn là công cụ không trích xuất/lưu/chặn OAuth credentials; batch nặng có thể bị rate limit. Cần đọc Additional Terms chính thức trước khi dùng cho sản phẩm.
  - Cài đặt (`curl -fsSL https://antigravity.google/cli/install.sh | bash`): chỉ lấy từ bình luận không chính thức [D, *chưa kiểm chứng*]; Windows `%LOCALAPPDATA%\agy\bin\agy.exe` theo issue #76.
- Vì không có gói trả phí: các lựa chọn hiện có cho "Gemini runtime" là (a) `gemini` + AI Studio free API key [?], (b) `agy` đăng nhập Google cá nhân (hạn mức rất nhỏ, ToS headless chưa rõ), (c) không hỗ trợ Gemini ở P0 (đúng với design "Gemini not installed -> not-installed evidence"). Quyết định runtime id (`gemini` hay `agy`) thuộc kiến trúc; **spec/design hiện dùng tên "Gemini"** nên cần xác nhận lại với chủ dự án vì hạ tầng Google đã đổi.

### 3.5 Những gì còn chưa kiểm chứng vì không cài
Toàn bộ mục 3: output thật của `gemini --version`, field cụ thể stream-json/`stats`, exit code thực tế, hành vi thiếu auth, cờ resume/cwd/system prompt/permission, quota thực, khả năng chạy headless với free key, hành vi trên Windows (`gemini.cmd` shim), và `agy` ngoài đọc tài liệu. Không cài Gemini/agy vì spike không được cài global và chủ dự án không có gói trả phí.

## 4. Khuyến nghị và bảng trạng thái

### 4.1 Cách spawn đề xuất (không shell)
```ts
// Linux/macOS
spawn(exe, args, { cwd: workspace, shell: false, detached: true,
  stdio: ['pipe','pipe','pipe'], env: allowlistedEnv, windowsHide: true });
// Windows: exe phải là .exe thật (hoặc process.execPath + entry .js); detached KHÔNG tạo group.
```
- `exe` là đường dẫn tuyệt đối đã resolve + probe; `args` là mảng (không nối chuỗi); prompt/system prompt truyền qua stdin stream-json hoặc args dạng phần tử riêng; **không** để input không tin cậy đi vào argv đầu (flag injection) — dùng `--` hoặc stdin.
- Claude start: `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --session-id <uuid> --permission-mode <mode> [--model m] [--system-prompt s] [--add-dir d]`. Đọc stdout theo dòng (NDJSON, bộ đệm theo `\n`, đừng giả định 1 chunk = 1 event), stderr tách riêng, `uuid` -> `eventId`.
- Claude stop: (1) đóng stdin (graceful, exit 0 [V Linux]); (2) sau T1 `kill(-pid,'SIGTERM')` (exit 143 [V]); (3) sau T2 `kill(-pid,'SIGKILL')`. Windows: (1) đóng stdin, (2) `taskkill /PID /T /F`.
- Probe Claude: `claude --version` + `claude auth status` (hai lệnh rẻ, không tốn token). "Capability start/output/stop = supported" chỉ được ghi khi có bằng chứng từ một lần chạy thật (smoke test có tốn token ~US$0.005) hoặc fake-adapter test — **không suy ra từ version/auth**, đúng nguyên tắc design §4 MOD-01.

### 4.2 Bảng trạng thái (verified / documented-unverified / unknown)
| Hạng mục | Claude Linux | Claude Windows | Gemini CLI Linux | Gemini CLI Windows |
|---|---|---|---|---|
| discover / version | verified (`--version`) | documented-unverified (`claude.exe` native; `.cmd` shim EINVAL) | documented-unverified (`gemini --version`, npm) | unknown (shim `.cmd`) |
| probe auth | verified (`auth status` JSON, exit 0/1; in-stream `authentication_failed`) | documented-unverified (cùng CLI) | unknown (chưa rõ lệnh/format) | unknown |
| start (headless) | verified (`-p`+stream-json, session-id) | documented-unverified | documented-unverified (`-p`, `--output-format stream-json`); free key [?] | unknown |
| output stream | verified (NDJSON events, delta text) | documented-unverified | documented-unverified (loại event có, field unknown) | unknown |
| stop | verified (EOF -> exit 0; SIGTERM -> 143; group kill) | documented-unverified (`taskkill /T /F`; EOF) | unknown (hành vi signal chưa thử; group kill chung đã verified với child mẫu) | unknown |
| resume/continue | verified (`--resume`) | documented-unverified | unknown (`-r`?) | unknown |
| usage reporting | verified (`total_cost_usd`, `usage.*`, `modelUsage.*`) | documented-unverified | documented-unverified (`stats`/`result`, field unknown) | unknown |
| miễn phí cho chủ dự án | n/a (đã có login subscription) | n/a | unknown: free Google login đã chấm dứt 2026-06-18; free API key [?] | như Linux |

Ghi chú: "Gemini CLI" nếu thực chất là `agy`: headless/usage field = documented-unverified (tài liệu chính thức), nhưng vẫn chưa chạy thử.

### 4.3 PTY cho P0?
**Không cần.** Lý do: (1) design chỉ yêu cầu P0 `start/output/stop`; `RuntimeOutputEvent` là các sự kiện có kiểu (`stdout/stderr/state/error`) và MOD-05 "no shell execution interface"; (2) Claude `-p --output-format stream-json` cho dữ liệu có cấu trúc qua pipe, kèm usage — **PTY làm mất cấu trúc** (escape sequence, TUI) và khó phân biệt state; (3) Gemini/agy cũng khai báo headless non-TTY (nhưng agy từng lỗi non-TTY < v1.1.1); (4) PTY cần `node-pty` (native addon, build theo OS; Windows dùng ConPTY) — thêm dependency, ngược quy tắc "không thêm dependency mới khi chưa hỏi" và tăng bề mặt rủi ro. PTY nên giữ cho P1+ nếu UI muốn "terminal tương tác thật" (người dùng gõ vào TUI). Nếu phải render "terminal" ở P0: hiển thị luồng event đã chuẩn hóa dạng log, không phải emulator. Việc có P0 hay không "continue" nhiều lượt: dùng `--resume` (một process mỗi lượt) hoặc stdin stream-json (một process sống) — không cần PTY.

### 4.4 Rủi ro mở
1. **Hook/MCP/plugin của người dùng chạy trong headless** (verified) -> thêm độ trễ ~10 s, process con, rò rỉ dữ liệu vào stream (`hook_response`), và hành vi không tái lập. Cân nhắc `--setting-sources`/`--safe-mode`; `--bare` hỏng với login OAuth. Cần chính sách cách ly cấu hình (quyết định ở plan; MOD-09).
2. **Stream-json là giao diện nội bộ có thể đổi** giữa các phiên bản CLI (version 2.1.332 đã có `capabilities[]` tự quảng bá). Adapter nên: ghim phạm vi version đã test, bỏ qua event/field lạ, probe theo `claude_code_version` trong `init`, bộ test contract với bản ghi event đã sanitize.
3. **Bí mật trong output**: `system/init` và `auth status` chứa đường dẫn, email, orgId, nội dung hook; không persist raw, redact trước khi lưu evidence.
4. **Xác thực/quota**: không có exit code riêng cho auth; dựa vào `assistant.error` và text; token hết hạn giữa phiên và lỗi 429 *chưa kiểm chứng*. `rate_limit_event` cho biết quota tài khoản (7 ngày đã ở mức cảnh báo trong lần thử) -> có thể dùng làm tín hiệu cảnh báo nhưng cần kiểm chứng ngữ nghĩa.
5. **Orphan sau crash backend** vì `detached:true` (child không chết theo parent); cần ghi pid/pgid/start-time và dọn khi restart (MOD-16); PID reuse -> so sánh start-time từ `/proc`.
6. **Windows hoàn toàn chưa kiểm chứng**: `taskkill /T` bỏ sót con mồ côi, shim `.cmd`, cấu trúc gói npm Claude, yêu cầu Git Bash. Cần một vòng spike trên máy Windows thật trước khi cam kết P0 cho Windows.
7. **Gemini**: chính sách sản phẩm Google thay đổi (free Google login đã ngừng từ 2026-06-18); free API key không rõ; `agy` có lỗi non-TTY lịch sử, hạn mức free nhỏ, ToS headless chưa xác nhận chính thức; tên runtime ("Gemini") trong spec có thể không còn khớp công cụ miễn phí. Cần quyết định sản phẩm và xác nhận lại bằng cài + chạy thật.
8. **Chi phí/usage**: `usage.input_tokens` và `modelUsage.inputTokens` khác nhau; `costBasis:"list"` không phản ánh phí thực của gói subscription; MOD-12 cần ghi rõ nguồn "reported" và không coi là hóa đơn.
9. **Permission handling**: chế độ mặc định `--permission-prompts host` cần host trả lời; nếu adapter không triển khai giao thức control thì hành vi treo/deny *chưa kiểm chứng* -> P0 dùng `dontAsk`/`plan` + allow-list `--tools`/`--allowedTools`; việc phê duyệt thật thuộc MOD-09, không phải adapter.
10. **Tính tái lập thí nghiệm**: các chạy thật được đo trên một máy với model alias `haiku` và gói team; thời gian/cost chỉ để tham khảo.

## 5. Bằng chứng thô (nằm ngoài repo, có thể xóa)
`/tmp/claude-1000/s/579325152930/scratchpad/spike/`: `run1.out`, `run2.out` (stream-json thật, chứa dữ liệu cục bộ — không đưa vào repo), `noauth.out`, `pgkill.js`, `claudekill.js`, `grandchild.js`, `stubborn.js`.

## 6. Nguồn
- Claude Code: `claude --help`, `claude auth --help`, chạy thật 2.1.332 (2026-12-05).
- Node child_process: https://nodejs.org/api/child_process.html ; CVE-2024-27980: https://nodejs.org/en/blog/vulnerability/april-2024-security-releases-2
- taskkill: https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/taskkill (cập nhật 2026-02-16)
- Claude Code Windows install: kết quả tìm kiếm tới https://code.claude.com/docs/en/troubleshoot-install và issue anthropics/claude-code (chỉ qua tìm kiếm, chưa đọc trực tiếp)
- Gemini CLI: https://geminicli.com/docs/cli/headless.md ; https://raw.githubusercontent.com/google-gemini/gemini-cli/main/README.md ; https://geminicli.com/docs/resources/quota-and-pricing.md ; https://geminicli.com/plans/ ; https://geminicli.com/docs/cli/tutorials/automation/ ; https://github.com/google-gemini/gemini-cli/discussions/27274 (2026-05-19)
- Antigravity CLI: https://antigravity.google/docs/cli/headless.md ; https://antigravity.google/docs/cli/gcli-migration ; https://github.com/google-antigravity/antigravity-cli/issues/76 ; https://discuss.ai.google.dev/t/is-it-allowed-for-an-open-source-tool-to-call-the-official-agy-cli-in-headless-mode/183429 (2026-09-17, không chính thức)
- Bên thứ ba (độ tin cậy thấp): https://dev.to/owen_fox/gemini-cli-free-tier-shut-down-6-fixes-that-work-2026-26hc ; https://aistudio.google.com/docs/rate-limits (không ngày).
