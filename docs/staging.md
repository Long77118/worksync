# WorkSync trên điện thoại

Môi trường staging dùng một Firebase project thử, một Cloudflare Worker và một URL HTTPS cố định của Cloudflare Pages. Passkey gắn với hostname của trang. Khi đổi hostname trang, người dùng cần đăng ký lại thiết bị.

## Firebase thử nghiệm

1. Tạo một Firebase project riêng, bật Email/Password và tạo Cloud Firestore ở chế độ Native với database mặc định. Đăng ký một Web App. Trong Authorized domains thêm hostname Pages thực tế. Dùng tài khoản và dữ liệu mẫu khi kiểm thử.
2. Đăng nhập Firebase CLI và triển khai cấu hình trong repo vào đúng project staging. Tạo service account Worker chỉ có quyền đọc/ghi Firestore và get/create/update tài khoản Firebase Auth, theo tài liệu triển khai.
3. Khởi tạo tài khoản quản trị bằng Application Default Credentials có quyền tương ứng.

```sh
npx firebase-tools login
npx firebase-tools deploy --only auth,firestore:rules,firestore:indexes --project YOUR_STAGING_PROJECT
npm run admin:init -- YOUR_STAGING_PROJECT YOUR_ADMIN_EMAIL "Quản trị WorkSync"
```

## Cloudflare

1. Bật workers.dev trong tài khoản Cloudflare. Worker dùng tên `worksync-api-staging` và URL `https://worksync-api-staging.YOUR_SUBDOMAIN.workers.dev`.
2. Tạo **mới** một Pages Direct Upload project, đặt production branch của project Pages là `staging`. Ghi lại URL thực tế Cloudflare cấp. Pipeline GitHub Actions sẽ cập nhật URL đó khi push lên staging.
3. Thiết lập ba secret cho Worker staging. PowerShell dùng `npx.cmd` nếu cấu hình máy chặn script npx.ps1. Dùng Wrangler đã khóa trong repo để tạo Pages project và thiết lập secret.

```sh
npx wrangler login
npx wrangler pages project create YOUR_PAGES_PROJECT --production-branch staging --force
npx wrangler secret put GOOGLE_SERVICE_EMAIL --config apps/api/wrangler.toml --env staging
npx wrangler secret put GOOGLE_PRIVATE_KEY --config apps/api/wrangler.toml --env staging
npx wrangler secret put DEVICE_HMAC_KEY --config apps/api/wrangler.toml --env staging
```

Private key được nhập vào prompt Wrangler. Với môi trường CI, tạo API token riêng cho Cloudflare Account dùng thử với quyền **Workers Scripts Edit** và **Cloudflare Pages Edit**. Chọn **Start from scratch → Start with an Account policy**, chọn đúng Cloudflare account và tìm hai nhóm quyền ở chế độ **Write** hoặc **Edit**. Lưu token trong repository secret `CLOUDFLARE_STAGING_TOKEN`.

## GitHub Actions

Trong Settings của repo, mở **Secrets and variables → Actions**. Tạo repository variables sau. Bật `WORKSYNC_STAGING_ENABLED` cuối cùng, sau khi các giá trị còn lại đã có.

| Biến | Giá trị |
| --- | --- |
| CLOUDFLARE_ACCOUNT_ID | ID tài khoản Cloudflare |
| WORKSYNC_PAGES_PROJECT | Tên Pages project |
| WORKSYNC_WEB_ORIGIN | URL HTTPS gốc của Pages, không có dấu / cuối |
| VITE_API_ORIGIN | URL HTTPS của Worker staging, không có dấu / cuối |
| VITE_FIREBASE_API_KEY | Web App apiKey |
| VITE_FIREBASE_AUTH_DOMAIN | Web App authDomain |
| VITE_FIREBASE_PROJECT_ID | Project ID Firebase staging |
| VITE_FIREBASE_APP_ID | Web App appId |
| WORKSYNC_STAGING_ENABLED | true |

Chạy workflow **Deploy staging** trên nhánh `staging` lần đầu. Các lần push tiếp theo tự triển khai. Workflow kiểm tra Worker health, CORS, bảo vệ đăng nhập và CSP của trang Pages. Muốn thử bằng tài khoản Wrangler đã đăng nhập ở máy, đặt các biến trên vào môi trường terminal và chạy `npm run deploy:staging`.

## Kiểm tra trên điện thoại

1. Mở URL Pages trên Safari hoặc Chrome. Dùng quản trị viên để tạo tài khoản thử và phân ca cho ngày hiện tại.
2. Trên đúng kết nối sẽ dùng để thử, đăng nhập quản trị và chọn **Mạng làm việc → Đăng ký IP hiện tại**. Khi thử 4G/5G, tắt Wi-Fi và thao tác trực tiếp trên điện thoại. Nút lưu lấy IP công cộng tại Cloudflare, còn IP nội bộ trong cài đặt điện thoại sẽ không khớp. Khi nhân viên thấy **Chưa xác minh**, đối chiếu **IP hiện tại** trên điện thoại với danh sách mạng và bấm **Kiểm tra lại mạng** sau khi đổi kết nối. IPv4 /32 và IPv6 /128 chỉ khớp một địa chỉ. Nếu nhà mạng đổi IP, đăng ký lại IP mới để thử. Dùng Wi-Fi có IP công cộng riêng ổn định cho mạng làm việc thực tế.
3. Đăng nhập tài khoản nhân viên trên điện thoại, tạo passkey rồi duyệt yêu cầu bằng quản trị viên. Thử vào ca, ra ca, tải lại để kiểm tra trạng thái và chuyển sang mạng khác để kiểm tra hành vi từ chối khi IP ngoài danh sách.
4. Sửa code, commit và push lên `staging`. Đợi GitHub Actions xanh rồi tải lại URL Pages hiện tại. Giữ nguyên URL trong suốt quá trình thử passkey.

- [Cloudflare Pages Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/)
- [Cloudflare Workers trên workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
- [Firebase Security Rules](https://firebase.google.com/docs/rules/manage-deploy)
