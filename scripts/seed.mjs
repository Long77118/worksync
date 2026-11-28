import { firebaseTools } from './firebase-tools.mjs';

const projectId = process.argv[2];
if (!projectId || projectId !== process.env.WORKSYNC_DEV_PROJECT) {
  console.error('Đặt WORKSYNC_DEV_PROJECT thành ID dự án Firebase development tương ứng, sau đó chạy npm run seed -- PROJECT_ID.');
  process.exit(1);
}
try {
  const firebase = await firebaseTools(projectId);
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const createdAt = new Date().toISOString();
  const shift = { id: 'seed_day', name: 'Ca mẫu · Dữ liệu giả', start: '08:00', end: '17:00', graceMinutes: 5 };
  const names = ['Nhân viên mẫu An', 'Nhân viên mẫu Bình', 'Nhân viên mẫu Chi'];
  const entries = [['shifts/' + shift.id, shift]];
  for (const [i, name] of names.entries()) {
    const uid = 'seed_staff_' + (i + 1);
    const id = uid + '~' + today;
    entries.push(['users/' + uid, { id: uid, name, phone: '+1202555010' + (i + 1), team: 'Dữ liệu giả', enabled: false, role: 'employee', createdAt }]);
    const startsAt = new Date(today + 'T08:00:00+07:00').toISOString();
    const endsAt = new Date(today + 'T17:00:00+07:00').toISOString();
    entries.push(['shiftAssignments/' + id, { id, userId: uid, shiftId: shift.id, name: shift.name, date: today, slot: 1, startsAt, endsAt, graceMinutes: 5 }]);
    if (i < 2) entries.push(['attendance/' + id, { id, assignmentId: id, userId: uid, date: today, shiftName: shift.name,
      startsAt, endsAt, checkIn: startsAt, checkOut: null, workedMinutes: 0, lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0 }]);
  }
  await firebase.commit(entries);
  console.log('Đã thêm hồ sơ, ca và bảng công giả. Seed không tạo tài khoản đăng nhập.');
} catch (error) {
  console.error('Seed thất bại:', error?.code ?? error?.message ?? 'Lỗi cấu hình Firebase.');
  process.exitCode = 1;
}
