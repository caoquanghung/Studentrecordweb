# Tình hình phiên study hiện tại

Ngày review: 2026-12-01. Code: branch `feat/least-assigned-selector` (commit `9081dc8`). Review dựa trên đọc code, chưa chạy thử trên trình duyệt.

Phần lõi (database, quota, hủy phiên, hoàn thành) chắc chắn và khớp spec. Ba vấn đề có khả năng làm **hủy oan phiên của người tham gia thật** đều nằm ở phần mạng và streaming: kiểm tra mạng hết hạn sau 2 phút, heartbeat quá nhạy, và video kế tiếp không được tải trước. Những điểm cần xác minh thêm được ghi rõ bên dưới.

## Luồng hiện tại

**Trước khi bắt đầu (5 bước, [StudyFlow.tsx](../src/components/study/StudyFlow.tsx)):** giới thiệu, đồng thuận, khảo sát đầu, phân bổ (giữ suất 30 phút), chuẩn bị (chọn streaming hoặc ZIP và kiểm tra âm thanh). Người tham gia có thể rời đi và quay lại; hệ thống tự quay về đúng bước. Tất cả ổn.

**Phiên nghiêm ngặt ([StudyRuntime.tsx](../src/components/study/StudyRuntime.tsx)):**

1. Màn hình xác nhận quy tắc. Bấm Start thì vào fullscreen và server tạo attempt.
2. Video tự phát lần lượt. Người tham gia không có nút điều khiển.
3. Heartbeat và đẩy telemetry 5 giây một lần.
4. Phiên bị hủy khi: ẩn tab, mất focus, thoát fullscreen, mất mạng, pause, tua, đổi tốc độ, lỗi media, buffering quá 5 giây, hoặc reload.
5. Hết video thì chuyển sang post-study, gửi xong thì hoàn thành.

Phía server ([0001_initial_study.sql](../database/migrations/0001_initial_study.sql)): bắt đầu, hủy, xóa telemetry, chặn event đến muộn và hoàn thành đều là hàm PostgreSQL có khóa dòng. Phần này tốt.

## Vấn đề và hướng giải quyết

### 🔴 Mức cao: nên sửa trước khi có người tham gia thật

**1. [Đã sửa 2026-12-01] Kết quả kiểm tra mạng chỉ có hiệu lực 120 giây, nên Start dễ thất bại**

- `STUDY_READINESS_TTL_SECONDS=120`, và `start_study_attempt` yêu cầu kết quả còn hạn. Quy trình gồm kiểm tra mạng, kiểm tra âm thanh, sang màn hình quy tắc, đọc rồi tick xác nhận, nên rất dễ vượt 2 phút.
- Khi đó Start báo lỗi `READINESS_REQUIRED` và người tham gia phải quay lại kiểm tra từ đầu. Với ZIP thì tệ hơn: trạng thái "sẵn sàng" chỉ nằm trong state của component, nên họ phải **import và hash lại toàn bộ file ZIP**, dù package vẫn còn trong bộ nhớ.
- Chế độ demo không kiểm tra thời hạn này ([demo-store.ts](../src/lib/study/demo-store.ts), `demoStart`), nên test bằng demo sẽ không thấy lỗi.
- **Hướng sửa:** khi bấm Start, tự gửi lại kết quả kiểm tra ngay trước khi gọi server. Với streaming thì đo lại 1 MiB (vài giây). Với ZIP thì gửi lại thông tin của package đã chuẩn bị. Ở bước Chuẩn bị, nếu `hasPreparedPackage()` đúng thì hiện "ZIP đã sẵn sàng" thay vì bắt import lại.

**2. [Đã sửa 2026-12-01; việc hủy ngay khi `offline` vẫn giữ nguyên, chờ owner quyết định] Heartbeat quá nhạy, và mỗi lần đều gọi Clerk cùng nhiều câu ghi database**

- **Phía client:** chỉ cần một heartbeat lỗi (do mạng hoặc server trả 5xx) là phiên bị hủy ngay ([StudyRuntime.tsx:172-173](../src/components/study/StudyRuntime.tsx#L172-L173)). Sự kiện `offline` cũng hủy ngay lập tức. Spec §8.2 cho phép chờ tới hết lease khi chỉ bị trễ đường truyền ngắn.
- **Phía server:** mỗi heartbeat và mỗi lần đẩy telemetry (tức 2 request mỗi 5 giây cho mỗi người) đều làm hai việc:
  - Gọi Clerk Backend API `users.getUser` ([auth.ts:26-27](../src/lib/auth.ts#L26-L27)).
  - Chạy khoảng 5 câu SQL, trong đó có UPSERT `app_users`, UPDATE `invitations` và UPSERT `participants` ([repository.ts:90-111](../src/lib/study/repository.ts#L90-L111)).
- Hệ quả: request chậm hơn, và nếu nhiều người xem cùng lúc thì có nguy cơ chạm giới hạn rate của Clerk. Site hosted đang dùng Clerk development instance (`pk_test`), loại này giới hạn chặt hơn; cần xem con số chính xác trong Clerk dashboard. Chỉ cần một lỗi 429 là phiên của người đó bị hủy, theo vấn đề phía client ở trên.
- **Hướng sửa:**
  - Client chỉ hủy khi server trả `ATTEMPT_INVALID`, hoặc khi không có heartbeat nào thành công trong `connectionTimeoutSeconds`. Lỗi mạng hoặc 5xx thì thử lại.
  - Server tách riêng đường xử lý cho heartbeat và events: dùng `userId` trong session để tra `participants` bằng một câu SELECT, không gọi `getUser` và không bootstrap.
  - Việc hủy phiên ngay khi `offline` nên để owner quyết định.

**3. [Đã sửa 2026-12-01; video đầu chưa được tải trước ở màn hình xác nhận] Không tải trước video kế tiếp, và thời gian khởi động bị tính là buffering**

- Mỗi video chỉ được tạo thẻ `<video>` khi tới lượt ([StudyRuntime.tsx:369-386](../src/components/study/StudyRuntime.tsx#L369-L386)), nên lúc chuyển bài trình duyệt phải tải từ đầu.
- `play()` khi chưa có dữ liệu sẽ phát sự kiện `waiting`. Sự kiện này bật luôn bộ đếm giới hạn buffering 5 giây, nên nếu video đầu hoặc video kế tiếp khởi động chậm hơn 5 giây thì phiên bị hủy với lý do `buffering-timeout`.
- Kiểm tra mạng chỉ đo throughput, không đo độ trễ khởi động.
- **Hướng sửa:**
  - Tải trước video đầu ngay ở màn hình xác nhận (`preload="auto"`, chưa phát).
  - Khi video hiện tại còn khoảng 30 giây, tải trước video kế tiếp bằng một thẻ `<video>` ẩn hoặc fetch đoạn đầu.
  - Đặt một khoảng chờ khởi động riêng (ví dụ 15 giây), tách khỏi giới hạn stall giữa chừng.
  - Khi có media thật, kiểm tra file MP4 có phải dạng faststart không, tức phần `moov` nằm ở đầu file.

### 🟠 Mức trung bình

**4. [Đã sửa 2026-12-01: dùng `fetch` `keepalive` khi `pagehide` thay cho `sendBeacon`] Thông báo hủy khi đóng trang có thể không gửi được, hoặc gửi quá sớm** ([StudyRuntime.tsx:137-150](../src/components/study/StudyRuntime.tsx#L137-L150))

- `sendBeacon` đang gửi Blob có type `application/json`. Chrome trước đây từ chối loại Blob này với beacon; cần thử lại trên Chrome hiện tại. Nếu bị từ chối thì server chỉ biết qua lease timeout (20 giây).
- Beacon được gửi trước khi người tham gia trả lời hộp thoại "Rời trang?". Nếu họ chọn "Ở lại", phiên vẫn đã bị hủy ở server và khoảng 5 giây sau sẽ báo lỗi.
- **Hướng sửa:** dùng Blob `text/plain` (server đọc JSON không phụ thuộc content-type) và chuyển beacon sang sự kiện `pagehide`.

**5. [Đã sửa 2026-12-01] Đồng bộ telemetry lúc kết thúc quá mong manh**

- Mỗi lần flush chỉ gửi 100 event ([telemetry-client.ts:52](../src/lib/study/telemetry-client.ts#L52)). Nếu hàng đợi còn hơn 100 event khi video cuối kết thúc, server chưa nhận `video_ended` cuối, dẫn tới `VIEWING_INCOMPLETE` và phiên bị hủy với lý do `telemetry-sync-failed`.
- Chỉ một lần flush lỗi ở cuối cũng hủy cả phiên dài.
- Khi complete, tình huống tương tự gây lỗi `SYNC_PENDING`.
- **Hướng sửa:** flush lặp cho tới khi hàng đợi trống, có giới hạn số lần, và thử lại với backoff trong lúc lease còn hạn.

**6. [Đã sửa 2026-12-01 cho trang người tham gia; trang admin chưa] Thông báo lỗi tiếng Anh, và mã lỗi bị mất**

- Ví dụ người tham gia sẽ thấy: "Không thể khởi động toàn màn hình/phát video: The study attempt could not be started." Họ không biết lý do là hết hạn kiểm tra mạng hay hết suất.
- **Hướng sửa:** thêm bảng chuyển mã lỗi (`READINESS_REQUIRED`, `RESERVATION_EXPIRED`, `NO_CAPACITY`…) thành câu tiếng Việt kèm việc cần làm tiếp.

**7. [Đã sửa 2026-12-01; độ trễ khởi động vẫn chưa được đo] Kiểm tra streaming còn hẹp so với spec §7.2** ([readiness-client.ts](../src/lib/study/readiness-client.ts))

- Chỉ tải thử 1 MiB đầu của video đầu. Không kiểm tra các video sau còn truy cập được.
- `canPlayType` chỉ xét MIME (`video/mp4`) mà không xét codec.
- **Hướng sửa:** gửi một range request 1 byte tới mọi video, và lưu chuỗi codecs trong metadata.

**8. [Đã sửa 2026-12-01] Server không kiểm tra độ phủ của lượt xem** (spec §10.3, "contiguous coverage")

- Điều kiện hoàn thành chỉ gồm `video_ended` đủ và đúng thứ tự, cộng thời gian trôi qua ≥ 90% tổng thời lượng. Thời gian trôi qua tính cả lúc buffering.
- Các checkpoint 1 giây/lần đã được ghi nhưng server không dùng tới.
- **Hướng sửa:** kiểm tra checkpoint của mỗi video không có khoảng trống quá N giây, và checkpoint cuối gần bằng thời lượng video.

**9. [Đã sửa 2026-12-01 cho Chrome/Edge; giải nén ZIP vẫn chạy trên main thread] Quy trình ZIP còn nặng** ([zip-client.ts](../src/lib/study/zip-client.ts))

- Tải ZIP xong, người tham gia phải tự chọn lại đúng file đó để import.
- Firefox và Safari không có `showSaveFilePicker`, nên chỉ dùng được cách dự phòng giới hạn 256 MiB. Bài giảng thật nhiều khả năng lớn hơn, nên sẽ không tải được.
- Hash chạy trên main thread, package mất khi reload, và thư mục OPFS cũ không được dọn (đã biết).
- **Hướng sửa:**
  - Thêm nút "Chuẩn bị trực tiếp": tải thẳng vào OPFS và kiểm tra hash ngay trong lúc tải, bỏ bước import.
  - Chuyển phần hash sang Web Worker.
  - Lưu danh mục OPFS trong IndexedDB để package sống qua reload và dọn được rác.
  - Ghi rõ là chỉ hỗ trợ Chrome và Edge.

### 🟡 Mức thấp / trải nghiệm người dùng

- **Màn hình xác nhận** không có countdown của suất giữ chỗ, cũng không báo khi kết quả kiểm tra mạng sắp hết hạn.
- **Màn hình Phân bổ** còn câu chữ cũ: "demo chọn combination đầu tiên", "bộ chọn mẫu" ([StudyFlow.tsx:123-124](../src/components/study/StudyFlow.tsx#L123-L124)). Giờ đã dùng `least-assigned-v1`.
- **Mất response khi complete:** nếu server đã hoàn thành nhưng response bị mất, người tham gia bấm gửi lại sẽ nhận `POST_STUDY_LOCKED` và bị kẹt trong fullscreen. Dữ liệu vẫn an toàn. Cách sửa: khi gặp lỗi thì gọi status trước, nếu đã hoàn thành thì chuyển sang trang hoàn tất.
- **Đã biết từ trước:** chưa có autosave post-study, chưa có nút Stop Study và Decline, và form còn lệch Appendix B/C.

## Đề xuất thứ tự sửa

1. Sửa **#1, #2 và #3** trước khi có người tham gia thật. Đây là ba nguyên nhân dễ làm hủy oan phiên nhất, và mỗi việc đều là thay đổi vừa phải.
2. Sau đó **#4, #5, #6**: nhỏ, sửa nhanh.
3. **#7, #8, #9**: làm cùng lúc với việc chuẩn bị media thật.
