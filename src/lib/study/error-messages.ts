/**
 * Participant-facing Vietnamese text for server error codes. Server messages are
 * English and meant for logs; the UI shows these instead, each with the next action.
 */
const MESSAGES: Record<string, string> = {
  NETWORK_ERROR: 'Không thể kết nối với máy chủ study. Hãy kiểm tra Internet rồi thử lại.',
  INTERNAL_ERROR: 'Máy chủ gặp lỗi tạm thời. Vui lòng thử lại sau ít phút.',
  AUTH_NOT_CONFIGURED: 'Hệ thống đăng nhập chưa sẵn sàng. Vui lòng liên hệ nhóm nghiên cứu.',
  UNAUTHENTICATED: 'Phiên đăng nhập đã hết. Hãy đăng nhập lại để tiếp tục.',
  UNAUTHORIZED: 'Bạn không có quyền thực hiện thao tác này.',
  FORBIDDEN: 'Bạn không có quyền thực hiện thao tác này.',
  VERIFIED_EMAIL_REQUIRED: 'Tài khoản cần có email chính đã được xác minh. Hãy xác minh email trong trang tài khoản rồi đăng nhập lại.',
  INVITATION_REQUIRED: 'Email này chưa được mời tham gia. Hãy đăng nhập bằng đúng email trong thư mời, hoặc mở link tham gia mà nhóm nghiên cứu gửi bạn.',
  INVITATION_LINK_INVALID: 'Link tham gia không đúng hoặc đã bị chỉnh sửa. Hãy kiểm tra lại link nhóm nghiên cứu gửi bạn.',
  INVITATION_LINK_REVOKED: 'Link tham gia này đã bị nhóm nghiên cứu thu hồi.',
  INVITATION_LINK_EXPIRED: 'Link tham gia này đã hết hạn.',
  INVITATION_LINK_EXHAUSTED: 'Link tham gia này đã đủ số người tham gia cho phép.',
  INVITATION_LINK_NOT_FOUND: 'Không tìm thấy link tham gia.',
  INVALID_INVITATION_LINK: 'Thông tin link tham gia chưa hợp lệ. Hãy kiểm tra nhãn, thời hạn và giới hạn lượt dùng.',
  PARTICIPANT_REQUIRED: 'Tài khoản này chưa được ghi nhận là người tham gia. Hãy tải lại trang hoặc đăng nhập bằng email được mời.',
  PARTICIPANT_NOT_FOUND: 'Không tìm thấy hồ sơ người tham gia. Hãy tải lại trang.',
  CROSS_ORIGIN_REQUEST: 'Yêu cầu bị chặn vì không đến từ trang study. Hãy mở lại website study.',
  CONSENT_REQUIRED: 'Bạn cần hoàn tất bước đồng thuận trước. Hãy quay lại trang chính.',
  PRE_STUDY_REQUIRED: 'Bạn cần hoàn tất khảo sát đầu trước khi nhận playlist.',
  NO_CAPACITY: 'Hiện chưa còn suất trống cho playlist nào. Vui lòng quay lại sau.',
  ASSIGNMENT_REQUIRED: 'Bạn chưa có playlist đang được giữ chỗ. Hãy quay lại trang chính để nhận playlist.',
  ASSIGNMENT_NOT_FOUND: 'Không tìm thấy playlist được giữ chỗ. Hãy quay lại trang chính.',
  RESERVATION_EXPIRED: 'Thời hạn giữ suất đã hết. Hãy quay lại trang chính để nhận playlist mới.',
  COMBINATION_UNAVAILABLE: 'Playlist này vừa bị thay đổi hoặc tạm ngừng. Hãy quay lại trang chính.',
  COMBINATION_NOT_READY: 'Playlist này chưa sẵn sàng. Hãy quay lại trang chính.',
  READINESS_REQUIRED: 'Kết quả kiểm tra nguồn phát đã hết hạn. Hãy quay lại bước chuẩn bị và kiểm tra lại.',
  READINESS_EVIDENCE_INVALID: 'Kết quả kiểm tra nguồn phát không đạt yêu cầu. Hãy kiểm tra lại hoặc chọn tải video về trình duyệt.',
  PACKAGE_UNAVAILABLE: 'Playlist này chưa hỗ trợ tải về trình duyệt. Hãy dùng streaming từ cloud.',
  MEDIA_NOT_CONFIGURED: 'Nguồn video của playlist chưa được cấu hình. Vui lòng liên hệ nhóm nghiên cứu.',
  DRIVE_NOT_CONFIGURED: 'Chưa cấu hình Google Drive: cần GOOGLE_DRIVE_API_KEY và GOOGLE_DRIVE_MEDIA_FOLDER_ID trên server.',
  DRIVE_UNAVAILABLE: 'Không đọc được Google Drive. Kiểm tra API key, quyền chia sẻ thư mục rồi thử lại.',
  DRIVE_FILE_NOT_FOUND: 'Không tìm thấy thư mục hoặc video trên Drive. Kiểm tra thư mục đã chia sẻ "Anyone with the link".',
  DRIVE_VIDEO_NOT_READY: 'Drive chưa xử lý xong một video đã chọn (thiếu thời lượng hoặc checksum). Đợi vài phút rồi tải lại danh sách.',
  INVALID_DESIGN: 'Thiết kế chưa hợp lệ: chọn 2–5 video khác nhau trong thư mục Drive và nhập số người tham gia dự kiến.',
  ALREADY_COMPLETED: 'Bạn đã hoàn tất study. Cảm ơn bạn đã tham gia.',
  ATTEMPT_INVALID: 'Phiên xem không còn hợp lệ. Hãy quay lại trang chính để kiểm tra suất.',
  ATTEMPT_NOT_FOUND: 'Không tìm thấy phiên xem. Hãy quay lại trang chính.',
  STALE_CONTROL: 'Phiên này đang được điều khiển ở tab khác hoặc đã cũ. Hãy đóng các tab khác và quay lại trang chính.',
  VIEWING_INCOMPLETE: 'Máy chủ chưa xác nhận bạn đã xem đủ các video.',
  VIEWING_ORDER_INVALID: 'Thứ tự xem video không hợp lệ.',
  VIEWING_COVERAGE_INCOMPLETE: 'Máy chủ không xác nhận được bạn đã xem liên tục toàn bộ video. Phiên này cần được xem lại từ đầu.',
  SYNC_PENDING: 'Dữ liệu phiên xem chưa đồng bộ xong. Vui lòng bấm gửi lại.',
  POST_STUDY_REQUIRED: 'Câu trả lời khảo sát cuối chưa được lưu. Vui lòng bấm gửi lại.',
  POST_STUDY_LOCKED: 'Khảo sát cuối không còn mở cho phiên này.',
  INVALID_FORM_RESPONSE: 'Một số câu trả lời chưa hợp lệ. Hãy kiểm tra lại các trường bắt buộc.',
  INVALID_CONSENT: 'Thông tin đồng thuận chưa đầy đủ. Hãy đánh dấu đủ các mục và nhập họ tên.',
  INVALID_SOURCE_MODE: 'Nguồn phát không hợp lệ. Hãy quay lại bước chuẩn bị.',
  ALGORITHM_NOT_CONFIGURED: 'Hệ thống phân bổ playlist chưa sẵn sàng. Vui lòng liên hệ nhóm nghiên cứu.',
};

/** Vietnamese message for a server error code; unknown codes keep the code for support. */
export function studyErrorMessage(code: string) {
  return MESSAGES[code] ?? `Không thể hoàn tất yêu cầu. Vui lòng thử lại (mã lỗi: ${code}).`;
}
