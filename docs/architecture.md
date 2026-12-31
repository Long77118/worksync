# Kiến trúc và dữ liệu

## Luồng xác thực

Firebase Email/Password cấp ID Token. Nhân viên đăng nhập bằng số điện thoại và mật khẩu. Ứng dụng chuyển số đã chuẩn hóa thành định danh Firebase nội bộ. Quản trị viên đăng nhập bằng email. Worker xác minh JWT RS256 bằng JWKS Firebase, kiểm tra project, issuer, audience, subject và thời gian, rồi tra hồ sơ Firestore và trạng thái tài khoản tại Identity Platform. Vai trò đến từ hồ sơ do server quản lý. Rules Firestore từ chối truy cập trực tiếp từ mọi Firebase client. Worker kiểm tra quyền theo API và theo người sở hữu bản ghi vì service account chịu chính sách IAM.

Nhân viên chưa duyệt chỉ nhận màn hình đăng ký hoặc phục hồi, với thông tin phiên tối thiểu. Khi đăng ký, trình duyệt gửi FingerprintJS visitorId. Worker dùng HMAC riêng theo mục đích, tạo ID và mã bí mật trình duyệt ngẫu nhiên, xác minh passkey, ghi yêu cầu chờ duyệt và lưu khóa công khai. Duyệt yêu cầu đổi thiết bị sẽ thu hồi credential và mã liên kết cũ trong cùng giao dịch. Với trình duyệt đã duyệt, Worker kiểm tra mã liên kết ngay cả khi FingerprintJS thay đổi hoặc tạm thời không đọc được. Tín hiệu mới chỉ được lưu sau khi xác minh passkey thành công. Tín hiệu trùng giữa các tài khoản được ghi cờ để quản trị viên xác minh.

Passkey có thể đồng bộ qua hệ sinh thái trình duyệt hoặc điện thoại. Worker ghi cờ WebAuthn backup eligibility và backup state, yêu cầu mã trình duyệt và xác minh người dùng ở mỗi lượt chấm công. Trong V1, mã trình duyệt nằm trong local storage của origin ứng dụng. Quyền kiểm soát hồ sơ trình duyệt, tài khoản đồng bộ passkey hoặc môi trường máy đã bị xâm phạm làm suy yếu tín hiệu liên kết. WorkSync kiểm tra trình duyệt đã được duyệt và không có cam kết nhận diện phần cứng.

Worker xác minh loại challenge, origin, RP ID và user verification, rồi kiểm tra chữ ký với khóa công khai và bộ đếm passkey khi chấm công. Challenge sống hai phút. Một lần gửi lại cùng assertion có thể nhận lại kết quả trong thời gian này, trong khi challenge chỉ tạo một lượt ghi. Giao dịch đọc lại bảng công, ca, hồ sơ, thiết bị và whitelist để đồng bộ với thay đổi đồng thời. Mọi thời điểm tính công dùng đồng hồ Worker.

## Quy tắc ca

Mỗi nhân viên được phân tối đa ba ca theo ngày bắt đầu. Mẫu ca có thể qua đêm. Bản phân ca lưu tên, giờ và dung sai tại lúc phân. Check-in mở trước giờ bắt đầu 60 phút và đóng tại giờ kết thúc. Check-out có thể thực hiện đến 4 giờ sau giờ kết thúc. Hệ thống ưu tiên ca còn mở. Khi ca đó đã quá giờ kết thúc và ca kế tiếp đã mở check-in, lượt vào mới ghi nhận ca trước quên ra trong cùng giao dịch.

Mỗi nhân viên có thể bật một lịch tự động, gồm lịch A/B hoặc 1–3 ca cố định lặp theo các thứ được chọn. Cả hai tự bổ sung 30 ngày tới. Khi lưu, Worker tính lại lịch trong giao dịch và so khớp mã xác nhận với bản xem trước. Lịch giữ từng ca đã phân, chỉnh hoặc gỡ tay, ca đã bắt đầu, ca đã chấm công và ca đang chờ điều chỉnh. Ngoại lệ cũ theo ngày vẫn áp dụng cho cả ngày. Ngày nghỉ đã duyệt được bỏ qua. Tắt lịch sẽ gỡ các ca tương lai do lịch đó tạo nếu ca chưa được bảo vệ.

Tổng giờ dùng các lượt đã đóng và tính từ giờ muộn hơn giữa check-in và giờ bắt đầu ca. Các khoảng được tính công của cùng một người được phép chạm mốc nhưng phải tách biệt. Điều chỉnh chồng lên một lượt đã đóng hoặc thời gian đã trôi qua của ca đang mở bị từ chối. Quản trị viên có thể sửa lại khoảng giờ sau khi đối chiếu với nhân viên. Dữ liệu thời điểm là ISO UTC và ngày công theo Asia/Ho_Chi_Minh.

## Schema

| Collection | Khóa | Trường chính |
| --- | --- | --- |
| users | UID Firebase | id, name, email, role, team, jobTitle (tùy chọn), enabled, activeDeviceId, pendingDeviceId, validAfter, provisioning |
| devices | UUID | userId, state, label, secretHash, fingerprintHash, fingerprintUntil, credentialKey, credentialType, backedUp, collision |
| webauthnCredentials | SHA-256 của credential ID | userId, deviceId, credentialId, publicKey, counter |
| authChallenges | UUID | userId, kind, value, expiresAt, deviceId, assignmentId, usedAt, assertionHash, result |
| workplaces | main | workplaceName, address |
| networkPolicies | workplace | networks với id, name, cidr, enabled, updatedAt |
| shifts | UUID | name, start, end, graceMinutes |
| shiftAssignments | UID~YYYY-MM-DD cho ca 1, hậu tố ~2 hoặc ~3 cho các ca sau | userId, date, slot, shiftId, name, startsAt, endsAt, graceMinutes |
| shiftRotations | UID | config, shifts, revision, nextRunOn |
| attendance | Mã phân ca | userId, date, assignmentId, startsAt, endsAt, checkIn, checkOut, workedMinutes, lateMinutes, earlyMinutes, overtimeMinutes, adjusted |
| deviceRequests | ID thiết bị | userId, deviceId, reason, createdAt, status, decidedAt, decisionReason |
| attendanceRequests | Mã phân ca | userId, date, checkIn, checkOut, reason, status, createdAt, decidedAt, decisionReason, baseVersion |
| auditLogs | UUID | actor, action, target, at, detail |

Các truy vấn theo nhân viên và ngày sử dụng chỉ mục ghép. Mỗi ca có tối đa một yêu cầu điều chỉnh đang chờ. Khi duyệt, Worker đối chiếu ca và lượt chấm hiện tại với dữ liệu lúc gửi trong cùng giao dịch ghi công. Yêu cầu cũ thiếu dữ liệu đối chiếu chỉ được duyệt khi ca chưa có lượt chấm. Lịch sử quyết định được giữ trong audit. Cấu hình nơi làm việc đặt tại workplaces/main.

## Mạng, quyền riêng tư và vận hành

- Khóa cũ `ws:device:<uid>` tiếp tục được dùng. Lượt đăng ký mới lưu riêng tại `ws:device-pending:<uid>`. Khi liên kết cũ còn hiệu lực, ứng dụng ưu tiên liên kết này. Chỉ chuyển mã mới sang khóa chính sau khi Worker xác nhận đúng tài khoản và thiết bị đang hoạt động. Mất hoàn toàn mã liên kết cần đăng ký và được quản trị viên duyệt lại. Không tự động cấp quyền từ passkey đồng bộ.
- Mạng cùng tên được nhóm trên giao diện. Từng dải vẫn có ID, phiên bản và trạng thái riêng. Cập nhật nhanh khác họ IP hoặc ra ngoài dải IPv4 nhiều địa chỉ cần xác nhận thêm riêng. Địa chỉ IPv6 hiện tại mặc định /64, địa chỉ nhập tay mặc định /128. Dải cũ không tự mở rộng. Staging ghi loại IP, trạng thái mạng và lý do thiếu liên kết khi tải phiên, không ghi giá trị liên kết hoặc IP cụ thể.
- Nếu cần quay lại, triển khai lại cả Worker và Pages ở commit trước. Không cần phục hồi cơ sở dữ liệu. Trước khi quay lại, nên hoàn tất duyệt và mở lại ứng dụng trên thiết bị mới để đồng bộ liên kết vì giao diện cũ không đọc khóa chờ duyệt.

- Xác thực IP dùng CF-Connecting-IP của request tại custom domain Worker. Không dùng dữ liệu địa chỉ do frontend khai. Giữ API ở tuyến Cloudflare trực tiếp, không đặt Worker proxy cùng zone trước nó. Tắt Pseudo IPv4 chế độ ghi đè.
- IP/CIDR xác định điểm ra Internet. VPN, proxy và CGNAT có thể chung điểm ra. Địa chỉ động cần được quản trị viên xác minh và cập nhật thủ công. 4G/5G chỉ được chấp nhận khi IP thực nằm trong whitelist. Trình duyệt không thu SSID, MAC hoặc vị trí GPS.
- Kiểm tra IP khi mở phiên và khi chấm công. Ứng dụng không theo dõi vị trí hoặc chấm công tự động trong nền. Service worker cache asset giao diện, không cache hoặc gửi lại API chấm công.
- Tín hiệu trình duyệt được băm và xóa bằng cron sau 90 ngày kể từ lần lưu gần nhất. Nếu lượt chấm công thiếu tín hiệu, thời hạn lưu cũ tiếp tục áp dụng. Challenge hết hạn được dọn hằng ngày. Khi thu hồi, Worker xóa khóa công khai và mã liên kết ngay. Thiết bị tự xử lý PIN hoặc sinh trắc học của passkey. V1 không lưu mẫu sinh trắc học.
- Audit ghi lý do điều chỉnh và thay đổi chính sách, không ghi mật khẩu, token, khóa, fingerprint hoặc IP mỗi lần chấm công. Lịch sử mạng lưu CIDR do quản trị viên cấu hình. Nhật ký từ giao diện chỉ đọc. Quản lý thời hạn lưu hồ sơ bảng công và audit theo chính sách của doanh nghiệp.
- CORS chỉ chấp nhận origin ứng dụng. Rate limit Cloudflare dùng ngưỡng 600/phút theo IP trước xác thực, 90/phút theo tài khoản sau xác thực và 18 thao tác ghi/phút theo tài khoản. Các ngưỡng áp dụng theo điểm hiện diện của Cloudflare. Tắt lưu request body trong dịch vụ log. Bảo vệ tài khoản quản trị bằng kiểm soát đăng nhập của nhà cung cấp danh tính và cấp IAM tối thiểu.

