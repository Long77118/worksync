# Kiểm thử và nghiệm thu

## Kiểm tra trong repo

- `npm test` chạy kiểm thử thời gian, phân ca, mạng và API. Test API dùng kho giao dịch kiểm thử và fixture WebAuthn ở cấp thư viện, bao gồm từ chối quyền truy cập và chấm công đồng thời. Môi trường thật dùng chữ ký WebAuthn, Firebase và Firestore.
- `npm run test:e2e` chạy luồng quản trị, bản demo nhân viên, xuất XLSX và bố cục mobile. Chrome desktop cũng dùng trình xác thực ảo để kiểm tra tạo passkey và xác minh chữ ký thật. Trình duyệt Playwright với cấu hình điện thoại kiểm tra viewport và thao tác. Nó không thay thế kiểm thử trình xác thực thật hoặc PWA đã cài trên điện thoại. Khi sandbox Windows chặn mọi lượt ghi tệp của Chromium, biến kiểm thử `WS_ALLOW_BLOCKED_CHROMIUM_DOWNLOAD=1` cho phép xác minh sự kiện tải và byte XLSX ngay trong trình duyệt. CI mặc định vẫn yêu cầu tải hoàn tất.

## Nghiệm thu trước khi dùng với dữ liệu thật

1. Tạo tài khoản thử trên Firebase development, phân ca hiện tại và cấu hình mạng riêng. Xác minh email/password đúng, sai và tài khoản bị vô hiệu hóa. Kiểm tra API từ origin đúng và origin khác.
2. Trên Chrome Android, Safari iOS và Chrome Desktop, đăng ký passkey, duyệt, làm mới và thực hiện hai lượt chấm công. Chạm nút xác minh riêng sau khi WorkSync đã tải challenge để kiểm tra yêu cầu thao tác trực tiếp của iOS. Thử từ trình duyệt thứ hai trước và sau phê duyệt. Xác nhận thiết bị cũ mất quyền. Kiểm tra passkey được đồng bộ giữa thiết bị và hồ sơ trình duyệt mới chưa duyệt.
3. Xác minh IPv4, IPv6 và CIDR. Thử Wi-Fi doanh nghiệp, mạng di động không được cấp quyền và mất mạng. Không có bản ghi hợp lệ khi thiếu kết nối. Kiểm tra IP động và thay đổi thủ công trong audit.
4. Thử hai thao tác hợp lệ đồng thời trên cùng ca và kiểm tra Firestore chỉ có một lượt tương ứng. Kiểm tra retry sau khi mạng rớt ngay lúc ghi và hết hạn challenge.
5. Đổi giờ điện thoại, xác nhận timestamp ghi bằng UTC từ máy chủ. Kiểm tra bước qua nửa đêm, trễ, sớm, tăng ca, quên chấm công, điều chỉnh được duyệt và xuất XLSX.
6. Dùng thiết bị thật để kiểm tra quyền WebAuthn ứng dụng iOS/Android, thông báo offline, dark mode, reduced motion, safe area, và cài ứng dụng từ trình duyệt. Kiểm tra cron dọn challenge và fingerprint, Cloudflare rate limit và kiểm soát IAM.

