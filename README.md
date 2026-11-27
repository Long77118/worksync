# WorkSync

Ứng dụng chấm công nội bộ cho cửa hàng và doanh nghiệp nhỏ. React và PWA chạy trên Cloudflare Pages. Hono chạy trên Cloudflare Workers, xác thực Firebase ID Token và truy cập Firestore qua REST.

## Mở bản demo

Cài Node.js 22 LTS và chạy trong thư mục dự án đã giải nén.

```sh
npm ci
npm run dev:demo
```

Nếu PowerShell chặn `npm.ps1`, chạy các lệnh với `npm.cmd`. Mở địa chỉ Vite in ra, thông thường là http://localhost:5173. Bản demo mở ở góc nhìn quản trị. Chọn **Chế độ demo** ở thanh trên để chuyển góc nhìn nhân viên. Dữ liệu giả được giữ trong phiên trình duyệt và có thể thay đổi ngay trên giao diện. Demo chạy độc lập với Firebase và Worker. Lệnh `npm run build:demo` tạo bản tĩnh tại `apps/web/dist/demo`.

## Thử trên điện thoại khi sửa code

Xem [hướng dẫn staging GitHub → Cloudflare → Firebase](docs/staging.md) để giữ một URL HTTPS ổn định cho passkey và tự triển khai khi push lên nhánh staging.

## Thiết lập ứng dụng thật

1. Tạo riêng dự án Firebase development và production. Bật Email/Password, tạo Web App, tạo Firestore Native ở gần người dùng và triển khai rules cùng indexes.
2. Thiết lập Worker, Firebase và IAM theo [hướng dẫn triển khai](docs/deployment.md).
3. Khởi tạo quản trị viên bằng `npm run admin:init -- PROJECT_ID ADMIN_EMAIL "Tên quản trị viên"`.
4. Sau khi triển khai, đăng nhập bằng quản trị viên, thêm mạng đầu tiên, tạo ca, tạo nhân viên và phân ca. Nhân viên đăng ký passkey, sau đó quản trị viên duyệt thiết bị.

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
