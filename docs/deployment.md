# Triển khai WorkSync

## Firebase

1. Tạo dự án riêng cho development và production. Bật Email/Password trong Authentication. Đăng ký ứng dụng Web và thêm domain Pages thật vào Authorized domains. Thêm localhost trong riêng dự án development. Thiết lập mẫu email đặt lại và chính sách mật khẩu. Nếu dự án có tính năng chặn đăng ký phía client, bật tính năng đó để hạn chế tạo tài khoản Firebase ngoài quy trình. Hồ sơ WorkSync luôn do quản trị viên cấp.
2. Tạo Firestore Native ở vị trí mong muốn, dùng database mặc định. Cài Firebase CLI theo tài liệu Firebase, đăng nhập và chạy từ thư mục WorkSync.

```sh
firebase deploy --only firestore:rules,firestore:indexes --project PROJECT_ID
```

3. Tạo service account riêng cho Worker với quyền Firestore đọc/ghi dữ liệu và các quyền Identity Platform `firebaseauth.users.get`, `firebaseauth.users.create`, `firebaseauth.users.update`. Có thể dùng Cloud Datastore User cho Firestore và custom IAM role cho Auth. Worker dùng OAuth khi gọi endpoint quản trị của Identity Platform. Cấu hình giới hạn API key của ứng dụng Web cho Firebase Authentication.
4. Chạy bootstrap từ máy quản trị qua Application Default Credentials của một tài khoản có các quyền tương ứng. Có thể dùng `gcloud auth application-default login` hoặc đặt `GOOGLE_APPLICATION_CREDENTIALS` trỏ tới tệp riêng trên máy. Bootstrap tạo tài khoản với mật khẩu ngẫu nhiên nếu chưa có. Người quản trị dùng **Quên mật khẩu** để đặt mật khẩu qua email. Hồ sơ Firebase hiện có với cùng email cũng được hỗ trợ.

```sh
npm run admin:init -- PROJECT_ID ADMIN_EMAIL "Tên quản trị viên"
```

## Development

- Sao chép `.env.example` thành `apps/web/.env.local` và điền cấu hình Firebase Web cùng URL Worker local.
- Sao chép `apps/api/.dev.vars.example` thành `apps/api/.dev.vars.development`. Điền email và khóa service account development, cùng chuỗi HMAC ngẫu nhiên ít nhất 32 ký tự. Điền private key với LF hoặc ký tự thoát \n. Khai báo Firebase project development tại `apps/api/wrangler.toml`.
- Chạy `npm run dev:api` và `npm run dev` trong hai terminal. Dùng đúng `http://localhost:5173` vì origin phải trùng. Khi kiểm thử local, Worker dùng `DEV_SOURCE_IP` cố định do người vận hành thiết lập. Worker production lấy IP từ Cloudflare.
- Seed development tùy chọn. Đặt biến môi trường `WORKSYNC_DEV_PROJECT` bằng ID dự án development và chạy `npm run seed -- PROJECT_ID`. Seed tạo hồ sơ giả vô hiệu hóa và dữ liệu minh họa. Tạo tài khoản thực để kiểm thử đăng nhập qua giao diện quản trị.

## Worker production

Đổi các hostname ví dụ trong `apps/api/wrangler.toml`. `WEB_ORIGIN` là origin đầy đủ của Pages. `RP_ID` là hostname của Pages, không có scheme hoặc cổng. `API_ORIGIN` và route custom domain phải trỏ đúng hostname API. Cố định origin và RP ID trước khi đăng ký passkey.

Đăng nhập Wrangler và chạy trong `apps/api`. Nhập bí mật qua prompt hoặc qua secret manager của CI. Dùng khóa HMAC riêng mỗi môi trường. Đổi khóa đó yêu cầu liên kết lại thiết bị.

```sh
npx wrangler secret put GOOGLE_SERVICE_EMAIL --env production
npx wrangler secret put GOOGLE_PRIVATE_KEY --env production
npx wrangler secret put DEVICE_HMAC_KEY --env production
npx wrangler deploy --env production
```

Kiểm tra endpoint `/health` để xác nhận cấu hình Worker. Sau đó đăng nhập và đọc phiên để kiểm tra Firebase Auth, IAM và kết nối Firestore. Xác nhận custom domain có HTTPS và trỏ trực tiếp đến Worker. Tắt chế độ Pseudo IPv4 **Overwrite Headers** và giữ header `CF-Connecting-IP`. Worker từ chối khi thiếu IP tin cậy hoặc nhận địa chỉ Pseudo IPv4 thay cho IPv6 thật. Dùng zone rule chặn subrequest Worker nếu zone có nhiều Worker dùng chung hostname API. [Cloudflare Pseudo IPv4](https://developers.cloudflare.com/network/pseudo-ipv4/)

## Cloudflare Pages

- Kết nối GitHub, để root repo, đặt build command `npm run build --prefix apps/web`, output directory `apps/web/dist/production`, và Node.js 22.
- Đặt `VITE_API_ORIGIN`, `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` trong biến build. Lệnh build đưa origin API đã xác thực vào CSP của bản Pages. Kiểm tra browser console và HTTPS khi triển khai.
- Với direct upload, chạy `npm run build --prefix apps/web` từ root và `npx wrangler pages deploy --project-name worksync-web` từ `apps/web`. Demo tĩnh dùng build khác và không cần Firebase. Triển khai demo vào project riêng nếu muốn chia sẻ.
- Cron Worker dọn challenge hết hạn và fingerprint hết thời hạn hằng ngày. Theo dõi kết quả cron và lỗi Worker qua Cloudflare. Dùng cấu hình riêng giữa development và production. GitHub workflow chỉ kiểm tra source và bundle.

## Mạng đầu tiên

1. Kết nối Internet của doanh nghiệp với VPN trên thiết bị quản trị đã tắt. Trong **Mạng làm việc**, bấm **Kiểm tra kết nối** và xem IP do Worker trả về. **Đăng ký IP hiện tại** dùng IPv4 /32 hoặc IPv6 /64. Nếu mạng cấp cả IPv4 và IPv6, kiểm tra cả hai đường kết nối và thêm từng dải do bộ phận mạng xác nhận. Khi nhập tay một IPv6 không có tiền tố, ứng dụng dùng /128.
2. Tạo tài khoản và lịch thử. Trên điện thoại đã duyệt, thử chấm vào và chấm ra trên Wi-Fi làm việc. Lặp lại trên dữ liệu di động để xác nhận thao tác bị chặn ngoài dải đã cấp. Chuyển sang mạng ngoài danh sách sau khi nút **Xác minh passkey** hiện rồi kiểm tra Firestore giữ nguyên bảng công.
3. Để thử giờ cao điểm, cho nhóm dự kiến dùng chung Wi-Fi chấm vào hoặc ra trong một phút. Kiểm tra lỗi 429, thời gian phản hồi và số lượt đã ghi. Sau đó thử tắt một dải đã cấp khi còn challenge đang mở.
4. Khi ISP đổi IP, đối chiếu địa chỉ nhân viên thấy trong màn hình chấm công, thêm dải đã xác minh rồi tắt IP cũ. Nếu ISP dùng CGNAT, IP công cộng có thể được nhiều thuê bao chia sẻ. Chọn đường Internet có IP ra riêng khi cần phân biệt điểm làm việc chính xác.

## Tài liệu chính thức và giấy phép

- [Firebase ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens), [endpoint tạo tài khoản của Firebase Admin SDK](https://github.com/firebase/firebase-admin-node/blob/master/src/auth/auth-api-request.ts), [Firestore REST](https://firebase.google.com/docs/firestore/use-rest-api), [Firebase JS SDK Apache-2.0](https://github.com/firebase/firebase-js-sdk/blob/main/LICENSE).
- [SimpleWebAuthn Server](https://simplewebauthn.dev/docs/packages/server) và [giấy phép MIT](https://github.com/MasterKale/SimpleWebAuthn/blob/master/LICENSE.md). [FingerprintJS 5 MIT](https://github.com/fingerprintjs/fingerprintjs/releases/tag/v5.0.0).
- [Cloudflare headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/), [Worker rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), [Cloudflare Pages build](https://developers.cloudflare.com/pages/configuration/build-configuration/).
- Các manifest npm của React, Motion, Tailwind, Vite, Workbox và ipaddr.js công bố MIT. Lucide dùng ISC và font Be Vietnam Pro dùng OFL-1.1.
- [Hono MIT](https://github.com/honojs/hono/blob/main/LICENSE), [Zod MIT](https://github.com/colinhacks/zod/blob/main/LICENSE), [jose MIT](https://github.com/panva/jose/blob/main/LICENSE.md), [fflate MIT](https://github.com/101arrowz/fflate/blob/master/LICENSE).

