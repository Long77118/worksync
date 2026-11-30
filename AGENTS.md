# WorkSync

- Dùng TypeScript strict và nội dung giao diện tiếng Việt. Dùng Asia/Ho_Chi_Minh cho ngày công, UTC cho thời điểm lưu.
- Mọi thao tác nhạy cảm đi qua Worker. Firebase Authentication cung cấp danh tính. Hồ sơ quyền hạn nằm trong kho dữ liệu của Worker.
- Chỉ tin thời gian server và IP từ kết nối Cloudflare đã định cấu hình. Một lần ghi công phải có challenge dùng một lần và passkey đã xác minh.
- Mọi thao tác cạnh tranh với chấm công phải kiểm tra phiên bản khi commit. Firestore dùng transaction của dịch vụ, còn D1 kiểm tra phiên bản trong batch SQL. Ghi nhật ký cùng lần commit đối với dữ liệu nội bộ.
- Demo có dữ liệu giả và không kết nối API. Tệp bí mật thuộc môi trường triển khai hoặc máy phát triển.
- Chạy npm run lint, npm run typecheck, npm run build và npm test sau khi thay đổi. Chạy Playwright cho luồng giao diện.
