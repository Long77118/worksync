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
2. Trên đúng kết nối sẽ dùng để thử, đăng nhập quản trị và chọn **Mạng làm việc → Kiểm tra kết nối**. **Đăng ký IP hiện tại** dựa trên IP công cộng và dùng IPv4 /32 hoặc IPv6 /64. Nếu đổi mạng giữa lúc xem trước và lúc lưu, ứng dụng yêu cầu kiểm tra lại. Khi nhân viên thấy **Mạng chưa xác minh**, đối chiếu **IP hiện tại** với danh sách mạng và bấm **Kiểm tra lại kết nối**. Bước nghiệm thu trên Wi-Fi và dữ liệu di động được mô tả trong [hướng dẫn triển khai](deployment.md).
3. Đăng nhập tài khoản nhân viên trên điện thoại, tạo passkey rồi duyệt yêu cầu bằng quản trị viên. Thử vào ca, ra ca, tải lại để kiểm tra trạng thái và chuyển sang mạng khác để kiểm tra hành vi từ chối khi IP ngoài danh sách.
4. Sửa code, commit và push lên `staging`. Đợi GitHub Actions xanh rồi tải lại URL Pages hiện tại. Giữ nguyên URL trong suốt quá trình thử passkey.

### Kiểm tra khôi phục đăng ký thiết bị

- Sau khi xác minh passkey mà mất phản hồi, mở lại **Thiết bị của tôi** bằng đúng trình duyệt và chọn **Khôi phục đăng ký**. Kiểm tra quản trị viên chỉ thấy một yêu cầu kể cả khi thử lại sau khi đã duyệt.
- Lượt đã được máy chủ ghi có thể khôi phục trong tối đa 24 giờ nếu trình duyệt vẫn giữ dữ liệu. Nếu máy chủ chưa nhận bước hoàn tất, thử lại ngay vì phiên xác minh ban đầu chỉ có hiệu lực trong hai phút. Nếu Safari và biểu tượng WorkSync trên Màn hình chính mở hai ngữ cảnh khác nhau, tiếp tục trong ngữ cảnh đã đăng ký.
- Khi dịch vụ tài khoản tạm thời gián đoạn, chọn **Thử lại**. Với phiên đã hết hiệu lực, chọn **Đăng nhập lại**.

- [Cloudflare Pages Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/)
- [Cloudflare Workers trên workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
- [Firebase Security Rules](https://firebase.google.com/docs/rules/manage-deploy)

## Chuyển staging sang Cloudflare D1

Firebase Auth vẫn xác thực bằng dự án Firebase staging hiện tại. Giữ domain Pages, Worker, `DEVICE_HMAC_KEY` và VAPID để trình duyệt giữ định danh thiết bị và đăng ký push. Production tiếp tục dùng Firestore theo cấu hình riêng.

### Chuẩn bị

- Tạo D1 `worksync-staging-d1` trong Cloudflare account đang chạy Worker. Chạy schema `apps/api/migrations/0001_documents.sql` trên database trống. Dùng bản mẫu và D1 riêng để kiểm thử trước khi chuyển.
- Tài khoản xuất Firestore cần quyền đọc các tài liệu và liệt kê collection. Dùng Google Application Default Credentials hoặc một access token ngắn hạn qua `WORKSYNC_GOOGLE_ACCESS_TOKEN`. Tài khoản nhập dùng quyền D1 Write qua Wrangler.
- Backup JSON và bản nhập SQL chứa dữ liệu nhân viên và cấu hình thiết bị. Lưu trong thư mục riêng có kiểm soát truy cập, ngoài cây Git. Duy trì bản sao Firestore và lưu backup theo chính sách nội bộ.

```sh
npx wrangler d1 create worksync-staging-d1 --location apac
npx wrangler d1 execute D1_ID --remote --file=apps/api/migrations/0001_documents.sql
```

### Chuyển nguồn dữ liệu

1. Đưa mã hỗ trợ D1 lên staging trong chế độ mặc định `firestore`. Đặt GitHub Actions variable `WORKSYNC_STAGING_D1_ID` bằng ID database đã tạo. Khi đã sẵn sàng, đặt `WORKSYNC_STAGING_DATA_MODE=maintenance` rồi chạy workflow **Deploy staging**. Chế độ này tạm ngừng endpoint có đăng nhập và Cron của Worker. Xác nhận `/health` trả `database: "maintenance"` và chờ các giao dịch Firestore đang chạy hoàn tất trước khi chụp bản sao. Với staging mới, chờ khoảng 5 phút để các giao dịch cũ hết hạn.
2. Xuất Firestore mặc định tại một mốc đọc cố định và nhập vào D1 mới. Lệnh xác minh so sánh số lượng, ID và nội dung của mọi bản ghi cấp gốc bằng SHA-256. `--activate` đánh dấu D1 sẵn sàng sau khi nội dung khớp. Công cụ giữ nguyên các ID chấm công, ca, tài khoản, thiết bị, passkey, challenge và subscription.

   ```sh
   node scripts/migrate-d1.mjs export FIREBASE_PROJECT /private/worksync-backup.json
   node scripts/migrate-d1.mjs prepare /private/worksync-backup.json /private/worksync-import.sql
   npx wrangler d1 execute D1_ID --remote --file=/private/worksync-import.sql
   node scripts/migrate-d1.mjs verify /private/worksync-backup.json D1_ID --activate
   ```

3. Đặt `WORKSYNC_STAGING_DATA_MODE=d1` và chạy **Deploy staging**. Đợi `/health` báo `database: "d1"`. Thử với quản trị viên và nhân viên đã duyệt thiết bị. Kiểm tra lịch thủ công và A/B, lịch sử và báo cáo tháng, mạng Wi-Fi, chấm vào/ra, điều chỉnh công và một thông báo thử trên thiết bị đã đăng ký.
4. Nếu cần quay lại trước khi D1 có thay đổi nghiệp vụ, đặt `WORKSYNC_STAGING_DATA_MODE=firestore` và triển khai lại. Sau khi D1 đã nhận ghi, chuyển sang `maintenance` và đối chiếu phần phát sinh ở D1 trước khi quay lại Firestore để tránh mất giờ công mới.

Ở D1, mỗi giao dịch kiểm tra các bản ghi đã đọc và tập kết quả truy vấn rồi ghi mọi thay đổi trong cùng một batch SQL. Giao dịch đọc dữ liệu đã đổi sẽ tự thử lại. Các lần ghi vẫn tăng phiên bản chung để tương thích với bản Worker cũ khi triển khai hoặc quay lui. Giữ cùng D1 nếu cần quay lại Worker trước đó. [Batch của D1](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) · [Giới hạn của D1](https://developers.cloudflare.com/d1/platform/limits/)

### Theo dõi độ ổn định

Trong Workers Logs của `worksync-api-staging`, lọc `event = worksync.request`. Bản ghi gồm tên tuyến cố định, mã HTTP, mã lỗi ứng dụng, thời gian tổng, thời gian chuẩn bị database, thời gian xác thực và số lần thử lại giao dịch D1. Worker ghi log riêng cho các tuyến chính và tắt log tự động của toàn bộ yêu cầu. So sánh các lượt chấm trong cùng khung giờ trước và sau khi triển khai, chú ý số lượt lỗi, số lần D1 phải thử lại và các lượt chậm nhất.
