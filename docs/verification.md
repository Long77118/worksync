# Kiểm thử và nghiệm thu

## Kiểm tra trong repo

- `npm test` chạy kiểm thử thời gian, phân ca, mạng và API. Test API dùng kho giao dịch kiểm thử và fixture WebAuthn ở cấp thư viện, bao gồm từ chối quyền truy cập và chấm công đồng thời. Môi trường thật dùng chữ ký WebAuthn, Firebase và Firestore.
- `npm run test:e2e` chạy luồng quản trị, bản demo nhân viên, xuất XLSX và bố cục mobile. Chrome desktop cũng dùng trình xác thực ảo để kiểm tra tạo passkey và xác minh chữ ký thật. Trình duyệt Playwright với cấu hình điện thoại kiểm tra viewport và thao tác. Nó không thay thế kiểm thử trình xác thực thật hoặc PWA đã cài trên điện thoại. Khi sandbox Windows chặn mọi lượt ghi tệp của Chromium, biến kiểm thử `WS_ALLOW_BLOCKED_CHROMIUM_DOWNLOAD=1` cho phép xác minh sự kiện tải và byte XLSX ngay trong trình duyệt. CI mặc định vẫn yêu cầu tải hoàn tất.

## Nghiệm thu trước khi dùng với dữ liệu thật

1. Tạo tài khoản thử trên Firebase staging, phân ca hiện tại và cấu hình mạng riêng. Xác minh đăng nhập nhân viên bằng số điện thoại và quản trị bằng email, kể cả mật khẩu sai và tài khoản bị vô hiệu hóa. Kiểm tra API từ origin đúng và origin khác.
2. Trên Chrome Android, Safari iOS và Chrome Desktop, đăng ký passkey, duyệt, làm mới và thực hiện hai lượt chấm công. Chạm nút xác minh riêng sau khi WorkSync đã tải challenge để kiểm tra yêu cầu thao tác trực tiếp của iOS. Thử từ trình duyệt thứ hai trước và sau phê duyệt. Xác nhận thiết bị cũ mất quyền. Kiểm tra passkey được đồng bộ giữa thiết bị và hồ sơ trình duyệt mới chưa duyệt.
3. Làm theo mục **Mạng đầu tiên** trong [hướng dẫn triển khai](deployment.md). Kiểm tra IPv4, IPv6, mạng di động, mất mạng, đổi đường mạng sau khi cấp challenge, tắt dải IP đang dùng và chấm đồng thời qua Wi-Fi chung. Đối chiếu IP đang hiển thị, số lượt ghi và nhật ký thay đổi mạng.
4. Thử hai thao tác hợp lệ đồng thời trên cùng ca và kiểm tra Firestore chỉ có một lượt tương ứng. Kiểm tra retry sau khi mạng rớt ngay lúc ghi và hết hạn challenge.
5. Đổi giờ điện thoại và xác nhận thời điểm chấm do máy chủ ghi. Kiểm tra ca qua đêm, trễ, sớm, tăng ca, quên lượt chấm và xuất XLSX. Thử điều chỉnh chồng giờ và thử duyệt một yêu cầu cũ sau khi ca đã chấm ra. Cả hai phải báo xung đột và giữ nguyên lượt hợp lệ.
6. Dùng thiết bị thật để kiểm tra quyền WebAuthn ứng dụng iOS/Android, thông báo offline, dark mode, reduced motion, safe area, và cài ứng dụng từ trình duyệt. Kiểm tra cron dọn challenge và fingerprint, Cloudflare rate limit và kiểm soát IAM.

