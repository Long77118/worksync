# WorkSync

Ứng dụng chấm công nội bộ cho cửa hàng và doanh nghiệp nhỏ. React và PWA chạy trên Cloudflare Pages. Hono chạy trên Cloudflare Workers, xác thực Firebase ID Token. Worker hỗ trợ Firestore và có thể dùng Cloudflare D1 trên staging.

## Mở bản demo

Cài Node.js 22 LTS và chạy trong thư mục dự án đã giải nén.

```sh
npm ci
npm run dev:demo
```

Nếu PowerShell chặn `npm.ps1`, chạy các lệnh với `npm.cmd`. Mở địa chỉ Vite in ra, thông thường là http://localhost:5173. Bản demo mở ở góc nhìn quản trị. Chọn **Chế độ demo** ở thanh trên để chuyển góc nhìn nhân viên. Dữ liệu giả được giữ trong phiên trình duyệt và có thể thay đổi ngay trên giao diện. Demo chạy độc lập với Firebase và Worker. Lệnh `npm run build:demo` tạo bản tĩnh tại `apps/web/dist/demo`.

## Thử trên điện thoại khi sửa code

Xem [hướng dẫn staging GitHub → Cloudflare → Firebase](docs/staging.md) để giữ một URL HTTPS ổn định cho passkey và tự triển khai khi push lên nhánh staging.

Xem [chuyển dữ liệu staging sang D1](docs/staging.md#chuyển-staging-sang-cloudflare-d1) để sao lưu Firestore, đối chiếu bản nhập và bật nguồn D1.

## Thiết lập ứng dụng thật

1. Tạo riêng dự án Firebase development và production. Bật Email/Password, tạo Web App, tạo Firestore Native ở gần người dùng và triển khai rules cùng indexes.
2. Thiết lập Worker, Firebase và IAM theo [hướng dẫn triển khai](docs/deployment.md).
3. Khởi tạo quản trị viên bằng `npm run admin:init -- PROJECT_ID ADMIN_EMAIL "Tên quản trị viên"`.
4. Sau khi triển khai, đăng nhập bằng quản trị viên, thêm mạng đầu tiên, tạo ca, tạo nhân viên và phân ca. Nhân viên đăng ký passkey, sau đó quản trị viên duyệt thiết bị.

## Xuất bảng công cuối tháng

Trong **Nhân viên**, quản trị viên có thể nhập hoặc xóa **Chức vụ** khi tạo và chỉnh sửa hồ sơ. Trường này độc lập với bộ phận và quyền đăng nhập. Hồ sơ cũ để trống. Khi xuất lại kỳ cũ, bảng dùng tên và chức vụ tại thời điểm rà soát.

Trong **Bảng công → Bảng công cuối tháng**, chọn kỳ và phạm vi, bấm **Rà soát tháng** rồi tải Excel. Sau khi đổi hồ sơ hoặc duyệt điều chỉnh, bấm **Rà soát lại** để lấy dữ liệu mới. Bản xuất theo bộ lọc ca vẫn là tệp riêng.

Trang **Bảng chấm công** dùng cùng danh sách với **Tổng hợp tháng**. Mỗi người có một ô cho mỗi ngày bắt đầu ca theo giờ Việt Nam.

- **X** khi tất cả các ca đã đủ lượt vào và ra, không còn mục cần đối soát. Ký hiệu này không quy đổi thành ngày lương.
- **P** khi đã duyệt nghỉ. Nếu có lượt chấm hoặc yêu cầu điều chỉnh trùng ngày nghỉ, bảng ưu tiên **!**.
- **!** khi có mục cần đối soát, gồm cả ca đang làm, lượt thiếu, nghỉ giữa ca vượt hạn hoặc yêu cầu chờ duyệt. Xem **Chi tiết đối soát** để biết từng ca.
- Ô trống cho ngày tương lai, ngày không có ca hay đơn nghỉ đã duyệt, hoặc còn ca chưa đến lượt và không có cảnh báo. Màu cam trên tiêu đề chỉ đánh dấu Chủ nhật.

## Chính sách chấm công

Trong **Cài đặt → Chính sách chấm công**, chọn **Chỉnh chính sách**. Nút **Xem và khôi phục mặc định** mở lại các giá trị gốc để xem trước. Chỉ khi bấm **Lưu chính sách** thì cấu hình mới có hiệu lực.

| Quy tắc | Mặc định | Phạm vi |
|---|---|---|
| Chấm vào sớm | 60 phút | 0–240 phút |
| Chấm ra muộn | 240 phút | 0–480 phút |
| Nghỉ giữa ca linh hoạt | 120 phút | 15–480 phút |
| Vào ca giữa sớm khi chờ duyệt giờ ra | Tắt | Chỉ áp dụng cho cặp ca theo giờ thực tế |
| Chấm vào sau khi quá hạn nghỉ | Bật | Tắt để yêu cầu điều chỉnh nếu đã quá hạn |

Mỗi nhân viên giữ chính sách tại lượt ghi công đầu tiên của ngày đó. Dữ liệu trước khi có tính năng này dùng mặc định. Các mốc vào sớm và ra muộn không thay thế khung giờ linh hoạt đã đặt. Giờ được phép chấm vào sớm không làm tăng số phút tính công ca cố định.

Khi bật vào ca giữa sớm, nhân viên cần gửi **Tôi quên chấm ra** trên trang chủ. Worker chỉ mở sớm nếu giờ ra đề xuất hợp lệ, yêu cầu vẫn chờ duyệt và bản ghi chưa thay đổi. Lượt vào ca giữa vẫn cần xác minh mạng, thiết bị và passkey. Chỉ sau khi quản trị viên duyệt giờ ra ca đầu mới tính thời gian nghỉ. Nếu từ chối sau khi đã chấm vào ca giữa, lượt vào vẫn được giữ.

## Phân ca linh hoạt quanh giờ nghỉ

1. Trong **Cài đặt → Phân ca linh hoạt**, chọn **Bật**. Tính năng mặc định tạm dừng.
2. Trong **Ca làm việc**, tạo mẫu **Ra ca đầu (ca 1)** và mẫu **Vào ca giữa (ca 2)**. Để trống cả hai ô giờ nếu chỉ dùng mốc nghỉ của chính sách. Khi đó ca 2 mở ngay sau lượt ra ca 1. Theo mặc định, nếu thiếu lượt ra ca 1 thì ca 2 mở từ giờ vào theo lịch. Bạn cũng có thể nhập đủ hai mốc cho từng khung, ví dụ khung ra 10:30–11:30 và khung vào 12:30–13:30. Các ca cùng ngày phải tách nhau.
3. Phân hai mẫu vào ca 1 và ca 2 cho nhân viên thử nghiệm. Lịch lặp yêu cầu cả hai mẫu cùng một ngày hoặc cùng một lượt A/B. Mốc giờ cuối của khung được tính hết phút hiển thị.
4. Bảng công tháng cộng giờ của từng ca, hiển thị thời gian nghỉ ở dòng ca 2 và đánh dấu khi nghỉ quá hạn của ngày công. Nếu ca 1 thiếu giờ ra, thời gian nghỉ để trống. Các mốc linh hoạt không dùng thông báo nhắc theo giờ mẫu. Mốc vào ca 1 và ra ca 2 vẫn có nhắc như ca thường.

Nếu cần dừng thử nghiệm, chọn **Tạm dừng** trong **Cài đặt → Phân ca linh hoạt**. WorkSync ngừng phân mới và ngừng bổ sung lịch lặp có mẫu linh hoạt. Ca đã phân vẫn theo khung đã công bố và giờ chấm công đã ghi tiếp tục dùng để đối soát. Hãy xử lý các ca linh hoạt còn mở hoặc đã lên lịch trước khi quay về phiên bản phần mềm cũ vì phiên bản đó chỉ hiểu giờ cố định.

## Thông báo nhắc chấm công

WorkSync gửi **Web Push** đã mã hóa bằng VAPID từ Cloudflare Worker đến endpoint mà trình duyệt cấp, kể cả endpoint do FCM vận hành. Dự án Firebase dùng Authentication và Firestore hiện có. Bạn có thể bỏ qua bước bật Firebase Cloud Messaging API, Firebase Messaging SDK và tạo service account riêng cho FCM. [Web Push và VAPID](https://github.com/block65/webcrypto-web-push/tree/master/packages/web-push)

1. Tạo một cặp VAPID riêng cho từng môi trường bằng `npx --yes web-push generate-vapid-keys --json`. Giữ cùng một cặp khóa qua các lần triển khai. Sau khi đổi khóa, người dùng cần đăng ký lại trên thiết bị.
2. Cấu hình các biến sau trên **Worker**, ví dụ bằng `npx wrangler secret put WEB_PUSH_PRIVATE_KEY --config apps/api/wrangler.toml --env staging`. Dùng cùng cách cho hai biến còn lại hoặc đặt khóa công khai và địa chỉ liên hệ trong cấu hình biến của Worker. Lưu khóa riêng trong Cloudflare Secrets hoặc môi trường phát triển cục bộ đã được Git bỏ qua. Frontend lấy khóa công khai qua API sau khi đăng nhập.

   | Biến | Giá trị |
   | --- | --- |
   | `WEB_PUSH_PUBLIC_KEY` | VAPID public key dạng base64url |
   | `WEB_PUSH_PRIVATE_KEY` | VAPID private key tương ứng dạng base64url |
   | `WEB_PUSH_SUBJECT` | Địa chỉ liên hệ dạng `mailto:...` hoặc URL HTTPS |

3. Triển khai Worker và Pages trên HTTPS. `apps/api/wrangler.toml` bật Cron `* * * * *` cho staging và production, cùng Cron dọn dữ liệu hiện có. Cloudflare chạy Cron theo UTC. Công thức nhắc dùng mốc UTC của từng ca và ngày công theo `Asia/Ho_Chi_Minh`. Khi VAPID chưa cấu hình, Cron bỏ qua phần gửi push. [Cấu hình Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
4. Giữ chỉ mục một trường cho `shiftAssignments.startsAt`, `shiftAssignments.endsAt`, `notificationJobs.nextAt` và `notificationLogs.at`. Firestore Standard tạo các chỉ mục này theo mặc định. Nếu đã miễn chỉ mục cho các trường này hoặc dùng Enterprise, tạo chỉ mục tương đương trước khi chạy. Dọn dữ liệu sử dụng thêm `notificationJobs.dueAt`, `notificationJobs.at` và `notificationHistory.updatedAt`. [Chỉ mục Firestore](https://firebase.google.com/docs/firestore/query-data/index-overview)
5. Quản trị viên mở **Thông báo** để chỉnh sáu mốc gửi, quản lý kho mẫu và thử gửi đến trình duyệt hiện tại. Nhân viên dùng thiết bị đã duyệt, mở **Hồ sơ → Thông báo**, rồi bật nhắc chấm công để cấp quyền. Trên iOS/iPadOS 16.4 trở lên, thêm WorkSync vào Màn hình chính và mở từ biểu tượng đã thêm trước khi cấp quyền. [Web Push trên iPhone và iPad](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

### Hộp thư và tín hiệu nhắc ca

- Chuông trên thanh trên cùng của nhân viên mở hộp thư riêng trên thiết bị đã duyệt. Hộp thư ghi nhận nhắc ca, xác nhận chấm công, lời chúc và thông báo thử từ khi triển khai. Dữ liệu trong `notificationInbox` và mốc đọc tất cả trong `notificationReadThrough` được dọn sau 30 ngày. Hộp thư đồng bộ khi tải lại dữ liệu, mở chuông hoặc nhận push.
- Số trên chuông là số tin chưa đọc. Trên PWA đã cài có hỗ trợ, số 1 trên biểu tượng ứng dụng nhắc còn một lượt cần chấm. Đọc tin không chấm công và không xóa lượt này. Khi nhận push trong nền, biểu tượng có thể cập nhật trước khi mở lại ứng dụng để đối chiếu giờ chấm mới nhất.
- Trong **Hồ sơ → Thông báo**, chuông nhẹ và rung đều mặc định tắt. Chạm vào ứng dụng để trình duyệt cho phép phát âm thanh. Khi tắt push, các tín hiệu dùng đồng hồ ở trang chủ đang mở. Khi chạy nền, hệ điều hành quyết định âm thanh và khả năng rung.

### Dữ liệu nghỉ và cách gửi

- Ngày không có ca đã phân không phát sinh nhắc. Khi admin duyệt đơn nghỉ, API lưu `notificationDaysOff/{uid}~{YYYY-MM-DD}`, gỡ các ca chưa bắt đầu của ngày đó và tính lại lượt A/B. Ngày nghỉ được tính theo ngày bắt đầu ca ở múi giờ Việt Nam, nên ca đêm của ngày trước vẫn có thể chấm ra. Cron kiểm tra cả ngày bắt đầu ca và ngày gửi. Dữ liệu cũ chỉ có trường `status: approved` vẫn được nhận diện theo khóa bản ghi.
- `notificationSubscriptions` lưu đăng ký theo thiết bị. `notificationPreferences` lưu lựa chọn người dùng, `notificationConfig/main` lưu công tắc và các mốc, `notificationTemplates` lưu mẫu thêm hoặc ghi đè. `notificationJobs` chống gửi trùng, `notificationHistory` theo dõi nội dung đã dùng và `notificationLogs` ghi phản hồi dịch vụ push.
- Cron chỉ lấy ca đến hạn theo giờ bắt đầu/kết thúc, gửi tối đa 24 lượt mỗi lần chạy và xét lại các mốc trong cửa sổ 4 phút. Lỗi tạm thời có phản hồi rõ ràng được thử tối đa 3 lần trong cửa sổ này. Kết quả mạng chưa xác nhận được ghi lỗi và giữ khóa lượt gửi để tránh phát lại. Khi dịch vụ nhận push, Android/iOS vẫn có thể trì hoãn hiển thị theo cài đặt thiết bị.
- Khi nghiệm thu trên staging, gửi một thông báo thử trong mỗi trạng thái mở ứng dụng, đưa vào nền và đóng cửa sổ ứng dụng. Bấm thông báo để kiểm tra mở màn hình chấm công, rồi đăng xuất hoặc thu hồi thiết bị và kiểm tra đăng ký bị gỡ. Bản demo mô phỏng cài đặt và lịch sử gửi trong tab. Lời chúc hoàn thành mặc định hiển thị trong app sau khi đủ giờ vào/ra của mọi ca trong ngày.

## Kiểm tra

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run build:demo
npx playwright install chromium webkit
npm run test:e2e
```

Kiểm thử E2E chạy bản demo trên Chromium desktop, Chromium với viewport Android và WebKit với viewport iPhone. Xem [kịch bản nghiệm thu trên môi trường thật](docs/verification.md) để kiểm tra Cloudflare, Firestore, WebAuthn và điện thoại thật.

## Tài liệu

- [Kiến trúc, schema và chính sách dữ liệu](docs/architecture.md)
- [Firebase, Cloudflare và triển khai](docs/deployment.md)
- [Kiểm thử và nghiệm thu](docs/verification.md)

`apps/web` chứa giao diện. `apps/api` chứa Worker. `packages` chứa kiểu dữ liệu, logic tính giờ và schema xác thực. `firebase` chứa cấu hình phân quyền và chỉ mục. `scripts` chứa công cụ khởi tạo và seed development.

### Kiểm tra nhắc ca và nghỉ linh hoạt

- Trong **Hồ sơ → Thông báo**, bật push và kiểm tra quyền trên đúng trình duyệt đã duyệt. Trạng thái sẵn sàng cho biết đăng ký trên trình duyệt khớp với máy chủ. Để kiểm tra hiển thị trên điện thoại, dùng **Gửi thông báo thử**. Nếu cần, chọn **Kết nối lại thông báo**. Thao tác này không thay đổi passkey.
- Khi mở ứng dụng, trình duyệt đã được cấp quyền và có tùy chọn push đang bật sẽ thử đồng bộ đăng ký còn thiếu. Các trình duyệt yêu cầu thao tác trực tiếp có thể cần bấm kết nối lại. Không có hộp thoại xin quyền tự động.
- Tùy chọn **Nhắc ca và đếm ngược trên trang chủ** hoạt động độc lập với push và lời chúc hoàn thành. Tắt hệ thống nhắc trong quản trị sẽ dừng cả nhắc ca và đếm ngược khi ứng dụng tải lại cấu hình.
- Sáu mốc ca cố định giữ nguyên cấu hình của admin. Với cặp ca linh hoạt, sau khi chấm ra ca đầu, WorkSync dùng giờ thực tế cộng thời lượng nghỉ của ngày công để tính hạn quay lại. Ví dụ với mặc định 120 phút, ra lúc 11:30 thì các mốc nhắc là 13:15, 13:25 và 13:30. Nếu hạn nằm ngoài khung được phép chấm vào ca giữa, ứng dụng ưu tiên khung giờ đã cấu hình và bỏ lời nhắc hết giờ nghỉ. Không gửi thêm sau khi đã chấm vào hay được duyệt nghỉ.
- Worker lưu mốc nghỉ trong `notificationBreaks` cùng giao dịch ghi công hoặc điều chỉnh. Cron dùng chỉ mục `dueAt` sẵn có và dọn mốc cũ sau một ngày. Không cần đổi schema D1 hoặc chuyển đổi dữ liệu. Lượt nghỉ đã bắt đầu trước khi cập nhật vẫn có đồng hồ trên trang chủ nhưng chưa được lập lịch push mới.
