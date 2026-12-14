# Agent Studio (tên tạm) — Tài liệu thiết kế sản phẩm

- Ngày: 2026-12-12
- Trạng thái: **đã được chủ sản phẩm duyệt ngày 2026-12-12**, kèm quyết định D8 về động cơ mô phỏng (mục 4.3.1). Bước kế tiếp là kế hoạch triển khai; chưa viết code sản phẩm trước khi có kế hoạch được duyệt.
- Chủ sản phẩm / người dùng duy nhất: tranphuc8a (một người, một máy)
- Ngôn ngữ giao diện và tài liệu: tiếng Việt (mã, định danh kỹ thuật dùng tiếng Anh)
- Nguồn: toàn bộ cuộc trao đổi thiết kế ngày 2026-12-12 và khảo sát repo `agent-os` hiện có

> **Cách đọc tài liệu này nếu bạn là agent sẽ triển khai.**
> Người dùng đã nhiều lần nhận được ứng dụng "phân tích rất hay nhưng làm ra không đúng ý". Tài liệu này được viết để chặn điều đó. Hãy đọc kỹ mục 1, 2 và 12 trước khi đọc yêu cầu chi tiết. **Làm đúng tinh thần quan trọng hơn làm đủ số tính năng.** Một ứng dụng đủ tính năng nhưng "đơn giản, không hơn prompt thủ công, giao diện xấu" là **thất bại**, dù mọi bài kiểm thử đều xanh.

---

## 1. Ý định và lý do (WHY)

### 1.1. Sản phẩm là gì

Một **webapp chạy cục bộ**, là nơi duy nhất người dùng làm việc với các AI agent, thay thế việc phải mở riêng Gemini CLI, Claude Code, VS Code extension... Người dùng giao một việc (dự án, nghiên cứu, khai phá ý tưởng, hỏi đáp...). Một **Director** (agent điều phối) cùng người dùng dựng ra một **đội agent** phù hợp với việc đó, chạy đội, báo cáo, nhận phản hồi và sửa lại cho tới khi người dùng duyệt. Đội agent hiệu quả được lưu lại để tái dùng.

### 1.2. Vì sao làm

- Người dùng đang dùng nhiều agent rời rạc (Claude CLI, Gemini CLI, Antigravity, OpenCode, VS Code extension), cấu hình phân mảnh, session nằm rải rác, không có cách nào cho chúng **cộng tác** với nhau.
- Người dùng đã thử `agent-os` (repo hiện có) và thấy nó **quá đơn giản, chưa đúng ý, giao diện kém**. Sản phẩm này làm lại vấn đề từ đầu, theo hướng "Director + đội agent".

### 1.3. Thước đo thành công duy nhất

> Người dùng thấy **đội agent cho output hữu ích hơn** việc tự nhắn prompt thủ công, và **tin** vào trạng thái hệ thống đang hiển thị.

Mọi quyết định thiết kế, khi bí, quay về câu này.

---

## 2. Anti-goals — năm lý do khiến người dùng BỎ sản phẩm

Đây là phần quan trọng nhất. Mỗi mục là một **ràng buộc nghiệm thu**, không phải lời khuyên. Agent triển khai phải chứng minh từng mục bằng bằng chứng cụ thể (xem mục 12).

| ID | Người dùng sẽ bỏ nếu... | Cam kết thiết kế (bắt buộc) |
|---|---|---|
| **AG-1** | **Output của đội vẫn tệ.** (Lý do lớn nhất. Chậm thì chấp nhận được.) | Có hệ chất lượng (mục 8): rubric theo loại task, agent kiểm chứng độc lập, "người đọc đại diện", hồ sơ gu người dùng. Director **không được** báo "xong" khi chưa qua kiểm chứng. |
| **AG-2** | **Pending lâu, không biết lỗi app hay agent đang suy nghĩ.** | Mô hình trạng thái sống (mục 7.3) luôn phân biệt được: đang suy nghĩ, đang chạy công cụ, chờ duyệt, nghi treo, mất kết nối. **Cấm** trạng thái hiển thị chung chung kiểu "pending/loading" kéo dài mà không giải thích. |
| **AG-3** | **UI/UX tệ:** xấu, vỡ chữ, quá nhiều chi tiết một trang, không theo hệ thiết kế. | Hệ thiết kế duy nhất (mục 9), một mục đích mỗi màn hình, chi tiết ẩn dần, kiểm thử tràn chữ và ảnh chụp so sánh. Người dùng duyệt mockup **trước** khi code giao diện. |
| **AG-4** | **Không hơn prompt thủ công.** | Có chế độ "so sánh với baseline" (mục 8.5) và hồ sơ gu người dùng (mục 8.4) mà prompt thủ công không có. Phải **chứng minh** được giá trị, nếu đội không hơn baseline thì hệ thống phải nói thẳng điều đó. |
| **AG-5** | **Director thờ ơ.** | Director chủ động (DIR-5): báo tiến độ có chủ ý, nêu rủi ro, gợi ý bước tiếp, hỏi khi thiếu thông tin. |

Anti-goal bổ sung (từ phân tích): **không được dựng "demo giả"**. Mọi trạng thái, tiến độ, token hiển thị phải xuất phát từ sự kiện thật của agent/tiến trình thật. Cấm dữ liệu mẫu cứng trong luồng người dùng (mục 12). Ngoại lệ duy nhất: **động cơ mô phỏng có nhãn "MÔ PHỎNG"** (mục 4.3.1), chạy qua đúng đường thật và không bao giờ được trình bày như kết quả thật.

---

## 3. Mục tiêu và không phải mục tiêu

### 3.1. Mục tiêu

- **G1.** Một nơi để giao việc và làm việc với đội agent, thay thế các CLI/extension rời rạc.
- **G2.** Director dựng, chạy, sửa đội agent cùng người dùng (xem mục 6.1 và 6.6).
- **G3.** Người dùng **nhìn thấy và sửa được** đội agent bằng canvas (mục 6).
- **G4.** Trạng thái thời gian thực **đáng tin** (mục 7).
- **G5.** Chất lượng output hướng tới "hữu ích với tôi", có hồ sơ gu (mục 8).
- **G6.** Lưu bền session, đội agent, bối cảnh, usage; đội tốt được lưu thành mẫu tái dùng (mục 10).
- **G7.** Quản lý cấu hình, skill, tool của các agent (mục 11).

### 3.2. Không phải mục tiêu (phiên bản đầu)

- Không đa người dùng, không cloud, không chia sẻ tài khoản.
- Không tự push/deploy/xóa hay thao tác không đảo ngược nếu người dùng chưa duyệt (vạch đỏ, mục 6.6).
- Không tự viết lại toàn bộ một agent runtime ngay từ đầu (xem quyết định động cơ, mục 4).
- Không cam kết đo chính xác token/chi phí khi động cơ là CLI dùng gói đăng ký (mục 4.3).
- Không phải marketplace, không có template công khai.
- Không dùng token đăng nhập (OAuth) của gói đăng ký ngoài CLI chính thức (mục 4.2).

---

## 4. Ràng buộc và quyết định đã chốt

### 4.1. Quyết định của chủ sản phẩm (đã chốt trong trao đổi)

| # | Quyết định |
|---|---|
| D1 | Hướng xây dựng **B**: dự án **mới**, mang theo có chọn lọc các phần đã kiểm chứng của `agent-os`. `agent-os` thành bản tham khảo đóng băng. |
| D2 | Mô hình lai **C** cho agent: mỗi agent = **Vai trò** + **Động cơ**. Bắt đầu bằng động cơ CLI, cắm thêm động cơ API sau. |
| D3 | Bố cục kanban hai tầng **C**: danh sách việc của người dùng bên trái, kanban job + DAG của story đang chọn bên phải. |
| D4 | Canvas dùng **ngăn chi tiết bên phải (inspector)**, không mở rộng node tại chỗ. |
| D5 | Director được tự sửa lỗi **tối đa 3 lần cho mỗi điểm lỗi**, sau đó mới hỏi người dùng, kèm **vạch đỏ** luôn phải hỏi (mục 6.6). |
| D6 | Người dùng là người chấm chất lượng cuối cùng. Có hồ sơ người dùng và hồ sơ gu. |
| D7 | Triển khai theo **lát cắt dọc**, mỗi lát chạy được end-to-end và được người dùng xem demo (mục 13). |
| D8 | Nếu động cơ CLI bằng gói đăng ký **không khả thi** (điều khoản hoặc kỹ thuật), **không dừng dự án**: dùng **động cơ mô phỏng** (mock) để tiếp tục các lát, gắn nhãn rõ, và đánh dấu mọi tiêu chí cần động cơ thật là "chờ động cơ thật" (mục 4.3.1). |

### 4.2. Ràng buộc về điều khoản dịch vụ (RỦI RO CAO — phải xử lý)

Người dùng hiện chỉ có **gói đăng ký** của từng hãng, chưa có API key (sẽ bổ sung sau). Kết quả tra cứu (thứ cấp, **chưa đọc điều khoản chính thức**, ngày tháng các nguồn lệch nhau):

- Anthropic: không cho dùng token OAuth của gói Free/Pro/Max trong sản phẩm hoặc dịch vụ khác, kể cả Agent SDK.
- Google: dùng phần mềm bên thứ ba "bám" vào OAuth của Gemini CLI/Antigravity có thể bị khóa tài khoản. Cách chính thức là API key.
- Chưa rõ: chạy **bản CLI chính thức không sửa đổi** làm tiến trình con trên máy người dùng.

**Quy tắc bắt buộc cho động cơ CLI:**
1. Chỉ gọi **bản CLI chính thức, không sửa đổi**, như người dùng gõ lệnh. **Cấm** đọc, sao chép, hoặc dùng lại token đăng nhập của CLI.
2. Với Claude: gọi thẳng `claude` chính thức. **Không** dùng bộ chuyển đổi dựa trên Agent SDK để chạy bằng gói đăng ký.
3. Trước khi bật chạy nhiều agent song song bằng gói đăng ký, **người dùng phải đọc điều khoản chính thức** và xác nhận. Hệ thống ghi nhận xác nhận này và hiện cảnh báo rủi ro (khóa tài khoản).
4. Giới hạn song song mặc định bảo thủ (xem NFR-3). Hạn mức gói đăng ký dùng chung nên Director phải biết tiết kiệm.
5. Mọi giả định về hành vi CLI (cờ dòng lệnh, đầu ra dạng luồng, system prompt) **phải được kiểm chứng bằng spike thật** ở Lát 1, không suy đoán.

### 4.3. Động cơ (Engine)

Mỗi agent khai báo động cơ: `cli:claude`, `cli:gemini`, `cli:opencode`, `cli:antigravity`, và sau này `api:<model>`.

- Lớp trên (Director, canvas, mô hình đội đã lưu) **chỉ làm việc với Vai trò**, không phụ thuộc động cơ. Đổi động cơ của một vai trò không được yêu cầu sửa đội đã lưu.
- Động cơ CLI: system prompt, công cụ do CLI quy định; usage chỉ là ước lượng nếu CLI không báo chính xác, **phải gắn nhãn "ước tính"** trên UI.
- Động cơ API (tương lai): kiểm soát đầy đủ prompt, công cụ, usage chính xác. Thiết kế giao diện động cơ sao cho thêm API không phải sửa canvas hay Director.
- Giao thức nối CLI: ACP (Agent Client Protocol) khả dụng cho Gemini CLI và OpenCode; Claude gọi trực tiếp. Kiểm chứng ở Lát 1.

#### 4.3.1. Động cơ mô phỏng (`mock:<kịch bản>`) — quyết định D8

Động cơ thứ ba, ngoài CLI và API: một agent **giả lập có kịch bản** để phát triển và kiểm thử khi chưa có hoặc chưa dùng được động cơ thật.

- **Mục đích:** (1) kiểm thử hệ thống, nhất là trạng thái sống (LIV), can thiệp (AUT), retry, khôi phục (PER) mà động cơ thật khó gây lỗi theo ý muốn; (2) **tiếp tục phát triển** khi động cơ thật chưa khả thi (D8); (3) cho người dùng xem và duyệt giao diện với dữ liệu sống.
- **Cách hoạt động:** chạy qua **đúng đường thật** (scheduler, SSE, DB, suy ra trạng thái từ sự kiện). Chỉ **nguồn sự kiện** là kịch bản: độ trễ, token giả, gọi công cụ, lỗi, treo, mất kết nối, xin phê duyệt, đầu ra theo mẫu. Kịch bản cấu hình được và tái lập được (cùng hạt giống, cùng kết quả).
- **Quy tắc bắt buộc (để không biến thành "demo giả", xem mục 12.2):**
  1. Mọi agent, session, báo cáo, usage **dùng động cơ mô phỏng phải hiện nhãn "MÔ PHỎNG"** thường trực, không thể ẩn.
  2. Output của động cơ mô phỏng **không bao giờ** được tính là bằng chứng chất lượng (QLT), kết quả baseline, hay usage thật. Usage mô phỏng hiện riêng, không cộng vào usage thật.
  3. **Không trộn âm thầm**: đổi một vai trò từ mô phỏng sang thật (hoặc ngược lại) là thao tác rõ ràng, có xác nhận.
  4. Một lát đạt trên động cơ mô phỏng được ghi **"ĐẠT (mô phỏng)"**, **chưa** tính là xong cho các tiêu chí cần động cơ thật (AG-1, AG-4, QLT, cổng "CLI thật" của Lát 1 và Lát 3, usage thật). Các hạng mục đó ghi **"chờ động cơ thật"** trong báo cáo.
- **Khi nào kích hoạt dự phòng:** nếu spike Lát 0 kết luận động cơ CLI không khả thi, builder tiếp tục Lát 1–7 trên động cơ mô phỏng, nêu rõ trong báo cáo, và giữ giao diện động cơ (mục 4.3) đủ trừu tượng để **cắm động cơ API** khi người dùng có key mà không sửa canvas hay Director.
- **Cảnh báo trung thực:** động cơ mô phỏng **không chứng minh** được giá trị cốt lõi (output hữu ích hơn prompt thủ công, AG-1/AG-4). Đó chỉ chứng minh luồng, trạng thái và giao diện. Sản phẩm chưa được coi là đạt mục tiêu 1.3 cho tới khi chạy động cơ thật.

### 4.4. Ràng buộc phần cứng và môi trường

- Máy: Ubuntu 26.04, Intel i3-7020U (2 nhân, 4 luồng), RAM 11 GB, NVMe 256 GB (hệ thống), HDD NTFS cho dữ liệu cũ.
- Màn hình máy là **1366×768**. Giao diện **phải dùng tốt ở 1366×768** (không thiết kế riêng cho màn lớn). Người dùng cũng điều khiển máy từ xa qua điện thoại (Tailscale + RDP/Moonlight), nên bố cục không được vỡ khi cửa sổ hẹp.
- Mỗi tiến trình `claude` quan sát được chiếm khoảng 450 MB RAM. Mức song song hợp lý là **3–4 agent**.
- **Mã nguồn và SQLite của dự án mới đặt trên NVMe**, không đặt trên HDD NTFS (repo `agent-os` hiện ở HDD làm mọi thứ chậm rõ rệt).
- Ứng dụng chỉ lắng nghe loopback; truy cập từ xa đi qua kênh người dùng đã có (Tailscale), không tự mở cổng ra ngoài.

### 4.5. Công nghệ (quyết định của tôi, dựa trên những gì `agent-os` đang dùng; builder có thể phản biện kèm lý do)

Node.js ≥ 22 + TypeScript, Fastify + zod (hợp đồng API), SQLite (better-sqlite3), SSE cho sự kiện thời gian thực, React + Vite, `@xyflow/react` cho canvas. **Thư viện giao diện/hệ thiết kế chưa chốt**: để quyết ở Lát 0 qua mockup người dùng duyệt (xem mục 9). Lý do: người dùng chê giao diện `agent-os` (đang dùng Ant Design), và lỗi có thể nằm ở cách dùng chứ không chỉ ở thư viện, nên cần xem mockup trước khi chọn.

---

## 5. Từ điển và mô hình khái niệm

| Thuật ngữ | Nghĩa |
|---|---|
| **Session** | Một lần làm việc cho một task cha, gắn với một Director và một đội. Lưu bền, tiếp tục được. |
| **Task cha / Story** | Việc lớn người dùng giao (dự án, nghiên cứu, ý tưởng, câu hỏi). Có thể phân rã thành Task con của người dùng. |
| **Job** | Việc nhỏ do Director giao cho một agent trong đội. Có kanban riêng. |
| **Director** | Agent điều phối: phân tích task, đề xuất đội, giao việc, theo dõi, báo cáo, sửa lỗi (có giới hạn). |
| **Vai trò (Role)** | System prompt + công cụ + hợp đồng vào/ra + rubric của một thành viên đội. |
| **Động cơ (Engine)** | Thứ thực thi vai trò: CLI hoặc API (mục 4.3). |
| **Đội (Team)** | Đồ thị có hướng (DAG) các vai trò và cạnh nối giữa chúng, thuộc về một session. |
| **Mẫu đội (Team Pattern)** | Một đội đã lưu để tái dùng cho việc tương tự. |
| **Cạnh (Edge)** | Quan hệ giữa hai vai trò (mục 6.3). |
| **Rubric** | Tiêu chí đánh giá output theo loại task (mục 8). |
| **Hồ sơ người dùng** | Trình độ, mục tiêu, tính cách, yêu cầu, gu của người dùng, Director đọc trước mỗi session (mục 8.4). |
| **Can thiệp (Intervention)** | Một lần Director tự sửa khi có lỗi (mục 6.6). |
| **Vạch đỏ** | Nhóm việc luôn phải hỏi người dùng (mục 6.6). |

---

## 6. Yêu cầu chức năng

Mỗi yêu cầu có ID ổn định. Agent triển khai báo cáo tiến độ theo ID (mục 12).

### 6.1. Session và Director (SES, DIR)

- **SES-1.** Người dùng tạo session cho một task cha bằng ngôn ngữ tự nhiên; session gắn với một Director.
- **SES-2.** Session lưu bền: task cha, đội, bối cảnh (context), lịch sử trao đổi, output, usage. Đóng và mở lại ứng dụng thì **session, Director và các worker vẫn còn và tiếp tục được**.
- **SES-3.** Danh sách session có trạng thái sống, tìm và lọc được.
- **DIR-1.** Nhận task cha, Director **phân tích trước** (loại task, độ khó, rủi ro, thông tin còn thiếu) và hiển thị phân tích đó cho người dùng.
- **DIR-2.** Director hỏi người dùng **chọn một**: (a) dùng **mẫu đội đã lưu** phù hợp (gợi ý các mẫu gần nhất kèm lý do), hay (b) để Director **tự dựng đội mới** cho task này.
- **DIR-3.** Với (b), Director đề xuất đội (vai trò, động cơ, cạnh, rubric). Người dùng xem trên canvas, nhắn Director chỉnh hoặc sửa tay, lặp tới khi **người dùng chốt**. Không chạy khi chưa chốt.
- **DIR-4.** Director đọc **hồ sơ người dùng** trước khi phân tích và dựng đội, và áp dụng vào mức diễn đạt, độ sâu, phong cách (mục 8.4).
- **DIR-5.** Director chủ động (**AG-5**): báo tiến độ có chủ ý (không spam), nêu rủi ro sớm, gợi ý bước tiếp theo, hỏi khi thiếu thông tin thay vì đoán. Mỗi lần báo phải có nội dung hữu ích (cái gì đã xong, cái gì đang chờ, cần người dùng làm gì).
- **DIR-6.** Khi có output cuối của cả đội, Director **tổng hợp và báo cáo** cho người dùng, kèm kết quả kiểm chứng và mức đạt rubric.

### 6.2. Dựng và duyệt đội (TEAM)

- **TEAM-1.** Mẫu đội lưu được từ một đội đã chạy hiệu quả, kèm: vai trò, động cơ gợi ý, cạnh, rubric, ghi chú "dùng khi nào". Tìm và áp dụng cho task khác.
- **TEAM-2.** Mỗi vai trò có: tên, mô tả, **động cơ**, system prompt, công cụ cho phép, hợp đồng vào/ra, rubric riêng (nếu có).
- **TEAM-3.** Đổi động cơ của vai trò không làm hỏng đội (mục 4.3).
- **TEAM-4.** Đội phải qua **kiểm tra hợp lệ** trước khi chạy: không vòng lặp vô hạn, mọi vòng có giới hạn lượt, mọi cạnh có hợp đồng, có ít nhất một bước kiểm chứng cho task cần chất lượng, tổng số agent song song không vượt giới hạn (NFR-3). Lỗi hiện rõ trên canvas.

### 6.3. Canvas (CAN)

- **CAN-1.** Canvas hiển thị cả đội. Mỗi node thể hiện: tên vai trò, động cơ, trạng thái sống, tiến độ, token. Node nhỏ gọn.
- **CAN-2.** Bấm node mở **ngăn chi tiết bên phải (inspector)** với các tab: *Vai trò*, *Prompt*, *Vào/Ra*, *Chat*, *Log*. Người dùng **sửa được** tại đây (khi đội chưa chạy, hoặc áp dụng cho lần chạy kế tiếp nếu đang chạy).
- **CAN-3.** Người dùng tự vẽ/sửa DAG: thêm/xóa vai trò, nối cạnh, đổi loại cạnh, sắp xếp. Mọi sửa tay đều qua kiểm tra hợp lệ (TEAM-4).
- **CAN-4.** Cạnh dùng các **nguyên liệu cố định**; mẫu theo task được **ghép** từ chúng (không thêm loại cạnh riêng cho từng loại task):
  - *bàn giao* (A → B);
  - *tách song song rồi gộp*;
  - *rẽ nhánh theo kết luận* (pass / fail / cần thêm thông tin);
  - *lặp có giới hạn* (quay lại bước trước, tối đa N lượt, N bắt buộc);
  - *cổng chờ người dùng*.
  Mỗi cạnh mang **hợp đồng** (dữ liệu chuyển) và **kết luận** do agent đứng trước trả ra.
- **CAN-5.** Mẫu tham khảo ghép từ nguyên liệu: *Code*: Coder → Reviewer →(fail: về Coder)→ Tester →(fail: về Coder)→ cổng duyệt. *Nghiên cứu*: Researcher → Mathematician → Critic →(bác: quay lại)→ Verifier → cổng duyệt. *Hỏi đáp*: Asker → Answerer →(thiếu thông tin: hỏi lại).
- **CAN-6.** Trạng thái hiển thị bằng **nhãn chữ kèm màu**, không chỉ màu (khả năng tiếp cận).

### 6.4. Kanban hai tầng (KAN)

- **KAN-1.** Bố cục **C**: bên trái danh sách việc của người dùng (task cha/story/task); chọn một story thì bên phải hiện **kanban job của agent** và **DAG** của đúng story đó.
- **KAN-2.** Việc của người dùng và job của agent là hai tầng riêng nhưng liên kết: story thể hiện tiến độ tổng hợp (ví dụ "3/7 job"), bấm vào đi tới job tương ứng.
- **KAN-3.** Cột job tối thiểu: Chờ, Đang chạy, Kiểm chứng, Cần bạn, Lỗi, Xong. Kéo thả đổi trạng thái chỉ cho phép khi hợp lệ (không giả mạo trạng thái do hệ thống suy ra).
- **KAN-4.** Dùng tốt ở 1366×768. Nếu chật, danh sách bên trái thu gọn, không vỡ.

### 6.5. Chạy, điều khiển, báo cáo và sửa lại (RUN)

- **RUN-1.** Director chạy đội theo DAG; trạng thái từng agent cập nhật **thời gian thực** (mục 7).
- **RUN-2.** Người dùng **chat riêng với từng agent** trong đội (tab Chat của inspector) khi nó đang chạy hoặc đã xong. Tin nhắn được ghi vào session và Director biết (không âm thầm).
- **RUN-3.** Người dùng có **stop** (cả session hoặc một agent), **continue** (tiếp tục từ chỗ dừng), **retry** (làm lại một job lỗi). Mỗi lệnh hiện kết quả thật (đã dừng thật hay chưa), không báo thành công khi chưa có bằng chứng.
- **RUN-4.** Sau báo cáo cuối, người dùng nhắn **Director** hoặc nhắn **thẳng một agent** để sửa. Director giao lại việc phù hợp cho các agent liên quan, đội chạy lại phần cần thiết và báo cáo lại, **lặp tới khi người dùng duyệt**.
- **RUN-5.** Mỗi lần người dùng duyệt hoặc chê một output, hệ thống hỏi **một câu lý do ngắn** (tùy chọn nhưng khuyến khích) và lưu vào hồ sơ gu (mục 8.4).

### 6.6. Quyền tự chủ của Director (AUT)

Nguyên tắc: **Director là người được ủy quyền thay người dùng, có giới hạn.**

- **AUT-1.** Khi một điểm lỗi thất bại, Director được **tự can thiệp tối đa 3 lần cho điểm lỗi đó**. Lần thứ 3 vẫn fail thì **dừng và hỏi người dùng**, kèm: đã thử gì, vì sao fail, đề xuất.
- **AUT-2.** Ba lần can thiệp **leo thang dần**, không lặp cùng một cách: (1) giao lại việc rõ hơn hoặc sửa prompt; (2) đổi agent hoặc động cơ; (3) đổi cấu trúc đội (thêm/bớt bước).
- **AUT-3.** Mọi can thiệp **ghi lại** (đổi gì, vì sao, trước/sau), hiện trên dòng thời gian của session, và người dùng **hoàn tác được**. Cấm sửa âm thầm.
- **AUT-4. Vạch đỏ — luôn hỏi người dùng, không tính vào 3 lần:**
  - hành động phá hủy hoặc không đảo ngược (xóa, ghi đè, push, deploy);
  - vượt ngân sách usage/chi phí đã đặt;
  - thay đổi quyền hoặc truy cập ngoài phạm vi session;
  - đổi mục tiêu của task cha.
- **AUT-5.** Đếm 3 lần theo **điểm lỗi** (node/job), không theo toàn session. Vòng lặp có giới hạn (CAN-4) và can thiệp của Director là hai cơ chế riêng nhưng vòng lặp đã hết lượt mới kích hoạt can thiệp.

---

## 7. Trạng thái thời gian thực và độ tin cậy (LIV, AG-2)

### 7.1. Nguyên tắc

Trạng thái hiển thị là **suy ra từ bằng chứng (sự kiện thật)**, không phải do giao diện tự khẳng định. Đây là nguyên tắc đã được kiểm chứng trong `agent-os` (ADR 0014); giữ nguyên tinh thần.

### 7.2. Kênh

SSE từ backend tới trình duyệt. Backend phát sự kiện có số thứ tự; client tự phát hiện **mất kết nối/mất sự kiện** và hiện nhãn, không im lặng.

### 7.3. Mô hình trạng thái của một agent (bắt buộc phân biệt)

| Trạng thái | Nghĩa | Bằng chứng |
|---|---|---|
| `queued` | Chờ tới lượt | Scheduler chưa dispatch |
| `starting` | Đang khởi động tiến trình/động cơ | Tiến trình đã spawn |
| `thinking` | Agent đang suy nghĩ | Có sự kiện/luồng đầu ra gần đây từ động cơ |
| `tool_running` | Đang chạy công cụ | Sự kiện bắt đầu công cụ chưa kết thúc |
| `waiting_user` | Chờ bạn duyệt hoặc trả lời | Có yêu cầu phê duyệt/hỏi đang mở |
| `stalled_suspected` | **Nghi treo** | Không có hoạt động quá ngưỡng, tiến trình còn sống |
| `disconnected` | **Mất kết nối giữa app và động cơ/trình duyệt** | Mất heartbeat |
| `failed` | Lỗi | Mã thoát/lỗi từ động cơ |
| `done` | Xong | Kết thúc thành công có kết quả |

- **LIV-1.** Mỗi agent hiển thị "**hoạt động cuối cách đây X giây**". Số này cập nhật liên tục.
- **LIV-2.** Phân biệt rõ **lỗi app** (`disconnected`, lỗi nội bộ) với **agent đang suy nghĩ** (`thinking`). Cấm trạng thái "pending" chung chung.
- **LIV-3.** Ngưỡng sang `stalled_suspected` cấu hình được, có mặc định hợp lý, và khi xảy ra phải hiện **hành động gợi ý** (chờ thêm, gửi lệnh nhắc, retry, stop).
- **LIV-4.** Mọi trạng thái `failed`/`stalled_suspected`/`disconnected` có **nhãn chữ** và lý do cụ thể nếu biết.
- **LIV-5.** Ở mức session có bảng tóm tắt: số agent đang suy nghĩ, chờ bạn, nghi treo, lỗi.

---

## 8. Hệ chất lượng (QLT, AG-1, AG-4)

Người dùng là người chấm chất lượng cuối cùng. "Tốt" nghĩa là **hữu ích và hiểu được với người dùng**; output chuẩn nhưng người dùng đọc không hiểu vẫn là tệ.

### 8.1. Rubric theo loại task

Mỗi task có rubric (mặc định theo loại, người dùng chỉnh được). Mặc định ban đầu:

| Loại task | "Tốt" với người dùng | Cơ chế kiểm chứng |
|---|---|---|
| Khoa học/nghiên cứu (ví dụ giả thuyết Riemann) | Tài liệu chặt chẽ, thuyết phục và **người dùng đọc hiểu được** | Agent kiểm chứng logic + **người đọc đại diện** (8.3) |
| Code | Demo chạy được, **đúng yêu cầu người dùng đưa**, UI/UX đẹp chuyên nghiệp | Đối chiếu từng yêu cầu với demo thật (kèm ảnh chụp), Reviewer riêng chấm UI/UX |
| Ý tưởng | **Wow**, không tầm thường | Agent **phản biện sự tầm thường**: so với ý tưởng hiển nhiên của prompt thuần, loại sáo rỗng |

### 8.2. Kiểm chứng độc lập

- **QLT-1.** Mọi task cần chất lượng có **ít nhất một agent kiểm chứng độc lập** (không phải chính agent tạo ra output).
- **QLT-2.** Director **không báo "xong"** khi chưa có kết quả kiểm chứng. Báo cáo cuối luôn kèm kết quả rubric.
- **QLT-3.** Kết quả kiểm chứng được lưu như bằng chứng của session.

### 8.3. Người đọc đại diện

- **QLT-4.** Agent đóng vai người dùng (theo **hồ sơ người dùng**, mục 8.4) đọc output và chỉ ra **chỗ khó hiểu**; Writer viết lại tới khi qua. Đây là cơ chế chính cho "tôi đọc hiểu được".

### 8.4. Hồ sơ người dùng và hồ sơ gu (PRO)

- **PRO-1.** **Hồ sơ người dùng**: kiến thức nền (ví dụ trình độ toán), tâm tư, tính cách, yêu cầu thường gặp, phong cách muốn nhận. Người dùng xem và sửa được. Director đọc trước mỗi session.
- **PRO-2.** **Hồ sơ gu**: mỗi lần duyệt/chê output (kèm lý do) được lưu và điều chỉnh rubric, prompt của các vai trò về sau. Càng dùng càng hợp người dùng.
- **PRO-3.** Dữ liệu hồ sơ **lưu cục bộ**, xem/xóa/xuất được; không gửi ra ngoài ngoài những gì gửi cho agent trong prompt (người dùng thấy được những gì được đưa vào prompt).

### 8.5. So sánh với baseline (AG-4)

- **QLT-5.** Tùy chọn **chạy thêm một agent đơn làm baseline** cho cùng task (một prompt thuần), hiện kết quả cạnh nhau để người dùng so sánh.
- **QLT-6.** Nếu đội không hơn baseline theo đánh giá của người dùng, hệ thống ghi nhận và nói thẳng (không che).

---

## 9. Giao diện và trải nghiệm (UX, AG-3)

### 9.1. Nguyên tắc

- **UX-1.** **Hệ thiết kế duy nhất**: màu, cỡ chữ, khoảng cách, thành phần đều theo một bộ token; không có kiểu thành phần riêng lẻ ngoài hệ. Chọn và chốt ở Lát 0 (mục 13).
- **UX-2.** **Một mục đích mỗi màn hình.** Không nhồi nhiều chi tiết một trang. Chi tiết ẩn dần (bấm mới mở: inspector, ngăn, tab).
- **UX-3.** **Không vỡ chữ**: không tràn, không cắt xấu, xuống dòng hợp lý với chuỗi dài **tiếng Việt có dấu**, tên dài, số lớn. Có kiểm thử tràn chữ (mục 12).
- **UX-4.** Dùng tốt ở **1366×768** và ở chiều rộng hẹp (điều khiển từ xa qua điện thoại).
- **UX-5.** Sáng/tối theo hệ điều hành.
- **UX-6.** Nhãn trạng thái bằng **chữ**, không chỉ màu.
- **UX-7.** Thao tác phá hủy/tác động cao nêu rõ đối tượng và hậu quả trước khi xác nhận.
- **UX-8.** **Người dùng duyệt mockup trước khi code giao diện** của mỗi màn hình chính. Không tự quyết giao diện thay người dùng.

### 9.2. Màn hình chính (đề xuất)

1. **Trang chủ**: tóm tắt các session đang chạy (trạng thái sống), việc cần bạn xử lý, nút tạo session.
2. **Session** (màn hình trung tâm): bên trái việc của bạn, bên phải kanban job + DAG (bố cục C); inspector mở khi chọn node; khung chat với Director.
3. **Thư viện mẫu đội**.
4. **Hồ sơ người dùng và gu**.
5. **Usage**: theo session, story, job, agent.
6. **Cấu hình agent**: skill, tool, MCP, cấu hình các CLI (mục 11).

Bố cục chi tiết trên 1366×768 là việc của Lát 0 (mockup do người dùng duyệt). Hai bản phác đã được người dùng chọn: kanban bố cục C, canvas + inspector bên phải (xem phụ lục A).

---

## 10. Lưu bền, usage, bối cảnh (PER, USG)

- **PER-1.** Lưu bền (SQLite trên NVMe): session, task cha/story, job, đội, vai trò, mẫu đội, hồ sơ, can thiệp, sự kiện, tin nhắn, output, bằng chứng kiểm chứng.
- **PER-2.** Khôi phục sau khi ứng dụng/tiến trình agent bị gián đoạn: trạng thái được dựng lại từ bằng chứng; phần không xác định được hiện rõ "không xác định", **không đoán**.
- **PER-3.** Bối cảnh (context) session lưu để tiếp tục; Director và worker còn nguyên khi mở lại.
- **USG-1.** Theo dõi **usage** theo session, story, task con, job, agent, động cơ: token (nếu có), thời gian, số lần can thiệp, số lần retry.
- **USG-2.** Mọi số liệu ước lượng có nhãn "**ước tính**". Cảnh báo khi gần ngân sách người dùng đặt.

---

## 11. Quản lý cấu hình agent (CFG)

(Lát sau cùng; không chặn các lát trước.)

- **CFG-1.** Phát hiện các agent/CLI có trên máy (Claude, Gemini, OpenCode, Copilot, Antigravity) và đọc cấu hình của chúng (file hướng dẫn, skill, MCP, hook, quyền).
- **CFG-2.** Hiển thị **cờ cảnh báo**: giá trị giữ chỗ chưa điền, MCP lỗi, quyền file quá rộng, skill trùng/thừa.
- **CFG-3.** Sửa cấu hình có **xem khác biệt (diff) trước khi ghi**, và hoàn tác được.
- **CFG-4.** Gán skill/tool cho **vai trò** trong đội, không chỉ cho CLI.

---

## 12. Rào chống lệch hướng (cho agent triển khai)

Phần này tồn tại vì người dùng đã nhiều lần nhận sản phẩm lệch so với phân tích. **Bắt buộc tuân thủ.**

1. **Truy vết theo ID.** Mọi PR/báo cáo tiến độ liệt kê ID yêu cầu đã hoàn thành (ví dụ `LIV-2, CAN-2`) kèm **bằng chứng**: lệnh chạy, ảnh chụp màn hình, log. Không có bằng chứng = chưa xong.
2. **Cấm demo giả.** Không dữ liệu mẫu cứng, không trạng thái giả, không "thành công" khi chưa có bằng chứng. Mọi trạng thái đi từ sự kiện thật chạy qua đường thật của hệ thống. **Ngoại lệ duy nhất được phép là động cơ mô phỏng (mục 4.3.1)**: nó được phép sinh sự kiện theo kịch bản, nhưng luôn gắn nhãn "MÔ PHỎNG" và không bao giờ được trình bày như kết quả thật. Kiểm thử phải có ít nhất một kịch bản chạy **CLI thật** khi động cơ thật khả dụng; nếu chưa khả dụng thì hạng mục đó ghi "chờ động cơ thật".
3. **Kịch bản vàng (golden scenario)** ở mục 14 là bài kiểm tra chấp nhận cuối cùng cho mỗi lát: người dùng (hoặc agent thay mặt, kèm ảnh chụp) chạy lại từng bước.
4. **Không tự đơn giản hóa.** Nếu một yêu cầu quá khó, **dừng và báo**, đề xuất phương án; không âm thầm bỏ hay thay bằng bản dễ hơn. "Ứng dụng quá đơn giản" chính là một lý do thất bại (AG-4).
5. **Giao diện phải được duyệt.** Không code màn hình chính khi chưa có mockup người dùng duyệt (UX-8). Kiểm tra giao diện bằng ảnh chụp ở 1366×768 và chiều rộng hẹp, kèm kiểm thử chuỗi tiếng Việt dài.
6. **Đánh giá độc lập.** Sau mỗi lát, một agent **khác** (không phải người viết) đọc diff và đối chiếu với ID và anti-goal, báo cáo sai lệch. Người viết không tự chấm.
7. **Tôn trọng ràng buộc ToS** (mục 4.2) và vạch đỏ (mục 6.6). Không đi đường tắt dùng token đăng nhập.
8. **Không mở rộng phạm vi.** Chỉ làm điều thuộc lát hiện tại. Ý hay ngoài phạm vi ghi vào danh sách đề xuất, không làm trước.
9. **Hỏi khi chưa rõ**, nhưng **chỉ** với điều thay đổi cái được xây (xem mục 17 về những gì để builder quyết).

---

## 13. Lộ trình theo lát cắt dọc

Mỗi lát phải **chạy trọn vẹn end-to-end** và qua **cổng nghiệm thu** (đạt các ID liệt kê + chạy lại phần liên quan của kịch bản vàng + người dùng xem demo). Không sang lát sau khi lát trước chưa qua cổng.

| Lát | Nội dung | ID chính | Cổng nghiệm thu |
|---|---|---|---|
| **0** | **Khảo sát & hệ thiết kế.** (a) Khảo sát `agent-os` xác định phần tái dùng được sạch (adapter chạy CLI, SSE, bảo mật loopback, trạng thái từ bằng chứng). (b) **Spike CLI thật**: xác minh cách chạy `claude`/`gemini`/`opencode` dạng không tương tác, đầu ra dạng luồng, system prompt, ACP, mức báo usage, ảnh hưởng điều khoản. (c) **Mockup các màn hình chính + hệ thiết kế** để người dùng duyệt. | UX-1, UX-8, 4.2 | Người dùng duyệt mockup; báo cáo spike có bằng chứng; danh sách tái dùng từ `agent-os`. |
| **1** | **Một agent, một session, trạng thái sống thật.** Tạo session, chạy **một agent CLI thật**, trạng thái sống đầy đủ (7.3), lưu bền và khôi phục khi tắt/mở lại, dòng thời gian. | SES-1..3, LIV-1..5, PER-1..3, ENG | Chạy CLI thật; cắt tiến trình để thấy `stalled/disconnected`; mở lại thấy session; ảnh chụp đúng 1366×768. |
| **2** | **Director + dựng đội + canvas.** Director phân tích, hỏi chọn mẫu/tự dựng, đề xuất đội, canvas hiển thị, inspector xem/sửa, kiểm tra hợp lệ, người dùng chốt. | DIR-1..4, TEAM-2..4, CAN-1..6 | Dựng đội cho task Riemann, sửa tay, chốt; kiểm tra hợp lệ chặn đội sai. |
| **3** | **Chạy đội.** Chạy DAG nhiều agent CLI thật song song có giới hạn, realtime, chat riêng từng agent, stop/continue/retry, báo cáo của Director. | RUN-1..3, DIR-5..6, NFR | Chạy đội thật, thấy từng agent, chat riêng, stop/retry thật. |
| **4** | **Vòng sửa và quyền tự chủ.** Báo cáo → phản hồi → giao lại; Director tự can thiệp ≤ 3 lần, ghi lại, hoàn tác, vạch đỏ. | RUN-4, AUT-1..5 | Cố tình gây fail để thấy 3 can thiệp leo thang rồi hỏi người dùng; vạch đỏ luôn hỏi. |
| **5** | **Hệ chất lượng.** Rubric, kiểm chứng độc lập, người đọc đại diện, hồ sơ người dùng và gu, so sánh baseline. | QLT-1..6, PRO-1..3, RUN-5 | Chạy kịch bản Riemann; người dùng chấm so với baseline. |
| **6** | **Kanban hai tầng, mẫu đội, usage.** | KAN-1..4, TEAM-1, USG-1..2 | Lưu và tái dùng một mẫu; usage theo session/story/job. |
| **7** | **Quản lý cấu hình agent.** | CFG-1..4 | Quét máy, cờ cảnh báo, sửa có diff. |

Ghi chú: Lát 1–3 chứng minh nền thật (agent thật, trạng thái thật). Nếu spike ở Lát 0 cho thấy một CLI không chạy được dạng cần thiết, **báo người dùng ngay** và tiếp tục theo quyết định **D8**: dùng động cơ mô phỏng (mục 4.3.1) cho các lát, ghi "ĐẠT (mô phỏng)" và đánh dấu "chờ động cơ thật" ở các hạng mục cần nó. Không được dừng dự án và cũng không được giấu việc đang chạy trên mô phỏng.

---

## 14. Kịch bản vàng (golden scenario) — bài kiểm tra chấp nhận

Task cha: **"Giải bài toán giả thuyết Riemann."** (Đây là bài toán mở; kỳ vọng thực tế là **các hướng thử, tài liệu, kiểm chứng từng bước, bản giải thích hiểu được**, không phải lời giải hoàn chỉnh. Mục đích kịch bản là kiểm tra hệ thống chứ không phải giải bài toán.)

1. Người dùng tạo session cho task cha. Trạng thái session hiện ngay (**LIV**).
2. Director phân tích task, hiển thị phân tích, đọc hồ sơ người dùng (**DIR-1, DIR-4**).
3. Director hỏi: dùng mẫu đội có sẵn hay tự dựng. Kho mẫu ban đầu **không có mẫu phù hợp** nên Director nêu rõ điều này và đề xuất tự dựng (**DIR-2**).
4. Director đề xuất đội (ví dụ Researcher, Mathematician, Critic, Verifier, Writer, Người đọc đại diện) hiện trên canvas. Người dùng bấm từng node xem vai trò, prompt, vào/ra, động cơ; sửa tay một prompt và một cạnh; nhắn Director chỉnh thêm; chốt (**DIR-3, CAN-1..4, TEAM-4**).
5. Director chạy đội. Người dùng thấy từng agent ở trạng thái đúng (suy nghĩ, chạy công cụ, chờ...), "hoạt động cuối cách đây X giây", tiến độ, token ước tính (**RUN-1, LIV, USG**).
6. Người dùng mở inspector của một agent, **chat riêng** với nó; thử **stop** rồi **continue** một agent; **retry** một job lỗi (**RUN-2, RUN-3**).
7. Cố tình làm một bước fail. Director tự can thiệp (leo thang), mỗi lần ghi lại; sau 3 lần vẫn fail thì hỏi người dùng (**AUT-1..3**). Một thao tác thuộc vạch đỏ luôn hỏi (**AUT-4**).
8. Có output cuối. Qua kiểm chứng logic và người đọc đại diện; Director báo cáo kèm kết quả rubric (**DIR-6, QLT-1..4**).
9. Người dùng nhắn Director (và một lần nhắn thẳng một agent) yêu cầu sửa; Director giao lại; đội cập nhật; lặp tới khi người dùng duyệt (**RUN-4**). Người dùng ghi lý do duyệt (**RUN-5, PRO-2**).
10. Người dùng đóng ứng dụng, mở lại: session, Director, đội, bối cảnh còn nguyên (**PER-2, PER-3**).
11. Người dùng lưu đội thành **mẫu**, tạo session mới cho task tương tự và áp dụng mẫu (**TEAM-1**).
12. Người dùng xem usage, story, job, can thiệp của session (**USG-1**) và so sánh với baseline đơn (**QLT-5**).

Kịch bản song song cho **task code** (kiểm tra demo đúng yêu cầu, UI đẹp) và **task ý tưởng** (kiểm tra "wow") dùng cùng khung, rubric khác.

---

## 15. Yêu cầu phi chức năng (NFR)

- **NFR-1.** Local-first, một người dùng, chỉ lắng nghe loopback, có chống CSRF/phiên cục bộ (tham khảo `agent-os` ADR 0004).
- **NFR-2.** **Redaction**: nội dung có thể chứa bí mật (token, đường dẫn) phải che trước khi hiển thị/lưu bản sao; không lưu bản sao thô không cần thiết.
- **NFR-3.** Số agent chạy song song mặc định **tối đa 3**, cấu hình được tới 4; hiển thị tải máy (RAM/CPU) và từ chối/xếp hàng khi quá tải.
- **NFR-4.** Mọi thao tác ghi quan trọng có thể hoàn tác hoặc có xác nhận (UX-7).
- **NFR-5.** Hiệu năng giao diện chấp nhận được trên i3-7020U (canvas với ≤ 20 node mượt).
- **NFR-6.** Kiểm thử: đơn vị cho logic (trạng thái, đếm can thiệp, kiểm tra hợp lệ DAG), tích hợp với **CLI thật** cho đường chính, ảnh chụp giao diện cho UX.

---

## 16. Cách tiếp cận đã cân nhắc (Approaches)

| Cách | Mô tả | Được | Mất |
|---|---|---|---|
| A | Phát triển tiếp trong `agent-os`, thêm module, viết lại client | Tận dụng 17 ADR, scheduler, kiểm thử | Phải sửa spec (mâu thuẫn "không thay giao diện nhà cung cấp"), vác 16 module P0 chưa nghiệm thu, mô hình "trung tâm quản trị" lệch với "Session+Director+Đội" |
| **B (chọn)** | **Dự án mới**, chép chọn lọc phần tốt của `agent-os` | Mô hình đúng ngay, làm theo lát cắt dọc | Dựng lại một phần (phê duyệt, khôi phục) |
| C | Tách lõi `agent-os` thành thư viện, app mới đứng trên | Không trùng lặp về lâu dài | Tốn công tách khi lõi gắn chặt mô hình cũ, repo ở HDD chậm |

Người dùng chọn **B**. Lưu ý: độ gắn kết của code `agent-os` **chưa được kiểm tra**; Lát 0 xác định cụ thể phần tái dùng.

---

## 17. Việc để builder quyết (đã cho phép)

- Cấu trúc thư mục, tên module, schema DB chi tiết.
- Thư viện giao diện/hệ thiết kế (**sau khi người dùng duyệt mockup**, mục 9).
- Cách cụ thể chạy từng CLI (sau spike Lát 0).
- Định dạng hợp đồng vào/ra giữa agent, ngưỡng `stalled_suspected` mặc định, chi tiết thuật toán lập lịch.
- Tên chính thức của sản phẩm (đang tạm là "Agent Studio").

Điều builder **không** được tự quyết: bất kỳ thay đổi nào chạm anti-goal (mục 2), vạch đỏ (6.6), ràng buộc ToS (4.2), hoặc bỏ/giản lược một yêu cầu (mục 12.4).

### 17.1. Lựa chọn của tôi sau lượt kiểm tra độc lập (người dùng xem và có thể đổi)

Một người đọc độc lập đã đọc tài liệu và nêu các điểm còn mơ hồ. Các điểm sau do **tôi quyết** (không phải người dùng đã đồng ý), builder làm theo trừ khi người dùng đổi:

| # | Chủ đề | Lựa chọn |
|---|---|---|
| C1 | Cách duyệt mockup | Mockup là **prototype HTML bấm được** (không cần Figma). Lát 0 duyệt **3 màn chính**: Trang chủ, Session (kanban bố cục C + canvas + inspector), khung chat với Director. Các màn còn lại duyệt ngay **trước lát tương ứng**. Mỗi màn tối đa **3 vòng chỉnh**; sau đó builder trình 2 phương án và người dùng chọn một. |
| C2 | CLI nào bắt buộc | `claude` là động cơ chính. **Lát 1 đạt** khi chạy `claude` thật. **Lát 3 đạt** khi một đội chạy với **ít nhất 2 động cơ khác nhau thật** (`claude` + `gemini`), để kiểm chứng tính tách vai trò/động cơ. `opencode` và `antigravity` là tùy chọn, thêm sau khi spike Lát 0 xác nhận khả thi. |
| C3 | Nghiệm thu mỗi lát | Agent triển khai **tự chạy kịch bản vàng phần liên quan** và nộp báo cáo theo ID kèm ảnh chụp/log. Người dùng duyệt qua báo cáo và **một buổi demo ngắn mỗi lát**. Việc **chỉ người dùng chấm được** (giao diện, mức hữu ích của output) luôn do người dùng. Agent đánh giá độc lập (12.6) được phép cùng nhà cung cấp, nhưng tính vào hạn mức nên chạy khi hạn mức còn. |
| C4 | Vạch đỏ với động cơ CLI | AUT-4 **phải thực thi thật**. Nếu một CLI không cho chặn trước khi thực thi, động cơ đó chỉ được chạy ở **chế độ chỉ-đọc hoặc phê duyệt từng bước**, và không giao cho vai trò có quyền ghi. Spike Lát 0 phải trả lời cho từng CLI. Mặc định mỗi session chạy trong thư mục làm việc riêng. |
| C5 | Thư mục làm việc | Mỗi session có workspace riêng trên NVMe. Task code: người dùng trỏ tới một repo có sẵn hoặc tạo mới. Agent **ghi** chạy song song dùng **git worktree riêng**; agent chỉ đọc dùng chung. Mọi thứ ngoài workspace là "ngoài phạm vi session" (AUT-4). |
| C6 | Đơn vị ngân sách (AUT-4, USG-2) | Mặc định: **thời gian chạy + số lượt gọi + token ước tính**. Phần trăm hạn mức của gói chỉ hiển thị nếu CLI báo được. Ngân sách do người dùng đặt cho mỗi session. |
| C7 | Dữ liệu ban đầu của hồ sơ (PRO-1) | Director **phỏng vấn ngắn** lần đầu, người dùng sửa tay bằng biểu mẫu. Chốt trước Lát 5. |

**Đã được người dùng trả lời:** nếu spike Lát 0 cho thấy chạy CLI chính thức bằng gói đăng ký không khả thi thì **tiếp tục bằng động cơ mô phỏng** (quyết định D8, mục 4.3.1). Người dùng chọn phương án này thay cho "chờ API key" hoặc "mua key ngay".

---

## 18. Rủi ro và câu hỏi còn mở

| # | Rủi ro / câu hỏi | Xử lý |
|---|---|---|
| R1 | Điều khoản chạy CLI chính thức dạng tiến trình con bằng gói đăng ký chưa rõ; có thể bị khóa tài khoản | Spike + người dùng đọc điều khoản chính thức; giới hạn song song; nếu không khả thi thì D8 (động cơ mô phỏng) và chuẩn bị động cơ API |
| R10 | Chạy lâu trên động cơ mô phỏng có thể tạo cảm giác "đã xong" trong khi chưa chứng minh được giá trị cốt lõi | Nhãn "MÔ PHỎNG" thường trực, ghi "chờ động cơ thật" trong mọi báo cáo, mục tiêu 1.3 chỉ đạt khi chạy động cơ thật |
| R2 | Hạn mức gói đăng ký dùng chung, nhiều agent có thể hết nhanh | Director biết tiết kiệm, hiển thị usage, ngân sách |
| R3 | CLI không báo usage chính xác | Gắn nhãn "ước tính" |
| R4 | RAM/CPU máy yếu | NFR-3, hiển thị tải |
| R5 | Đội agent không hơn prompt thủ công | Chế độ baseline, nói thẳng kết quả |
| R6 | Giao diện lại "phèn" | Mockup duyệt trước, hệ thiết kế, kiểm thử tràn chữ, ảnh chụp |
| R7 | Bài Riemann là bài toán mở, dễ gây kỳ vọng sai | Nêu rõ kỳ vọng ở mục 14 |
| R8 | Quét/lưu nội dung session có thể chứa bí mật | NFR-2 |
| R9 | Mức hỗ trợ ACP/headless của từng CLI chưa kiểm chứng | Spike Lát 0 |

---

## Phụ lục A. Phác thảo giao diện đã được người dùng chọn

Các bản phác nằm ở `/home/tranphuc8a/agent-os-brainstorm/.superpowers/brainstorm/81126-1797028970/content/`:
- `kanban-layout.html` — người dùng chọn **C**.
- `canvas-inspector.html` — người dùng chọn **A (inspector bên phải)**.

Đây là phác thảo cấu trúc, **không phải thiết kế hình ảnh cuối**; thiết kế hình ảnh được chốt ở Lát 0.

## Phụ lục B. Tham khảo từ `agent-os` (cần khảo sát ở Lát 0)

Repo: `/mnt/Study/repositories/agent-os` (chỉ đọc, đóng băng). Ứng viên tái dùng: adapter chạy CLI (ADR 0005, 0009, 0013), truyền sự kiện SSE (0003), mô hình phiên cục bộ và CSRF (0004), trạng thái suy ra từ bằng chứng (0014), scheduler và điều khiển run (0016, 0017), quy ước phê duyệt (0012). Spec có sẵn: `docs/spec.md`, `docs/design/`. Ràng buộc đặc biệt: spec hiện ghi "không phải mục tiêu: thay thế giao diện chính thức của nhà cung cấp AI", mâu thuẫn với sản phẩm này, nên **không** tái dùng spec nguyên văn.
