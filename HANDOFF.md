# Handoff phiên 2026-12-12 (tóm tắt để phiên khác tiếp tục)

## 1. Sản phẩm mới: Agent Studio (tên tạm)
- **Tài liệu thiết kế đã được người dùng duyệt:** `~/agent-os-brainstorm/docs/superpowers/specs/2026-12-12-agent-studio-design.md` (18 mục, 2 phụ lục). Đọc mục 1, 2, 12 trước.
- Tóm tắt: webapp cục bộ thay thế Gemini CLI/Claude Code/VS Code ext. Session → **Director** → **đội agent** (DAG) dựng và duyệt trên canvas, chạy realtime, báo cáo, sửa lại, lưu thành mẫu.
- Quyết định đã chốt: **B** (dự án mới, tái dùng có chọn lọc từ `agent-os`), mô hình **C** (agent = Vai trò + Động cơ; động cơ `cli:*`, `api:*`, `mock:*`), kanban bố cục C, canvas + inspector phải, Director tự sửa ≤3 lần/điểm lỗi + vạch đỏ, **D8: nếu CLI gói đăng ký không khả thi thì dùng động cơ mô phỏng có nhãn**.
- Lộ trình 8 lát (0–7). **Chưa viết code, chưa có repo.** Dự án mới phải đặt trên NVMe, không đặt trên HDD NTFS.
- Bước kế tiếp đề xuất: kế hoạch triển khai cho **Lát 0** (khảo sát `agent-os`, spike CLI thật, mockup 3 màn chính để người dùng duyệt). Chưa chạy bước viết kế hoạch.
- Phác thảo UI đã chọn: `.superpowers/brainstorm/81126-1797028970/content/` (kanban-layout.html, canvas-inspector.html). Server mockup đã dừng.
- Rủi ro lớn nhất: điều khoản dịch vụ khi chạy CLI bằng gói đăng ký (Anthropic/Google). Mới tra cứu thứ cấp, **chưa đọc trang chính thức**.

## 2. Cấu hình máy đã thay đổi (Ubuntu 26.04, i3-7020U, 11 GB RAM)
- Đã tắt: `rygel`, `cups-browsed`, `ModemManager`. **RDP (`gnome-remote-desktop`) đã bật lại** vì người dùng điều khiển từ xa qua Tailscale + RDP.
- Đã cài **Sunshine** `2026.914.233613` (`.deb` ubuntu26.04, SHA-256 đã kiểm). Service: `app-dev.lizardbyte.app.Sunshine`. Mới có encoder phần mềm (`libx264`); chưa cài `intel-media-va-driver`. **Người dùng cần** tự đặt mật khẩu ở `https://localhost:47990` và ghép Moonlight (IP Tailscale `100.81.31.23`).
- `ufw`: mở cổng Sunshine **chỉ trên `tailscale0`** (47984/47989/48010 TCP, 47998–48000 và 48002 UDP).
- `~/.claude/settings.json`: **đã gỡ** quy tắc deny `Bash(curl:*)` theo yêu cầu người dùng; thêm 4 quy tắc allow `curl` giới hạn vào GitHub (Sunshine). Cân nhắc đặt lại deny nếu không còn cần.
- File tải về: `~/dl-sunshine/` (xóa được).

## 3. Việc còn dở (chưa làm, người dùng chưa chọn)
- Dọn: bản tailscale snap lỗi (`snap remove tailscale`), revision snap cũ (~3 GB), cache npm/apt/journal, `~/.caveman` 1,4 GB.
- Chuyển repo `agent-os` và dự án đang làm từ HDD NTFS sang NVMe (nguyên nhân chính khiến máy ì).
- Cấu hình agent: dọn `~/.claude/CLAUDE.md` (còn ~20 dòng mẫu chưa điền), `chmod 600` cho `~/.mcp.json`, `~/.claude/settings.local.json`, `~/sudo.cred.md`; MCP `github/gitlab/atlassian` đang lỗi (thiếu token, thiếu `uvx`); 170–217 skill ở tier REVIEW; đo độ trễ 10 hook `caveman-proxy`.
- Điều tra: SMART của ổ HDD (`sudo smartctl -a /dev/sda`), `NetworkManager-wait-online` và `x-systemd.automount` cho 3 mount NTFS (trước khi động vào cần hỏi, vì người dùng làm việc từ xa).

## 4. Lưu ý khi làm việc với người dùng
- Dùng tiếng Việt. Người dùng làm việc từ xa qua Tailscale + RDP + app Windows trên điện thoại: **không tắt dịch vụ mạng/RDP khi chưa hỏi.**
- Quy trình trong CLAUDE.md: đọc file liên quan, trình bày kế hoạch, **chờ duyệt** trước khi sửa; không thêm dependency mới khi chưa hỏi; tạo tóm tắt tiếng Việt sau khi xong.
- Có file `~/sudo.cred.md` chứa mật khẩu sudo (người dùng chỉ định dùng). Không in nội dung ra, không đưa vào tài liệu.
