import { randomBytes, randomUUID } from 'node:crypto';
import { firebaseTools } from './firebase-tools.mjs';

const [projectId, rawEmail, displayName] = process.argv.slice(2);
if (!projectId || !rawEmail || !displayName || !rawEmail.includes('@')) {
  console.error('Usage: npm run admin:init -- PROJECT_ID EMAIL "Tên quản trị viên"');
  process.exit(1);
}
const email = rawEmail.trim().toLowerCase();
try {
  const firebase = await firebaseTools(projectId);
  let user = await firebase.lookup(email);
  if (!user) {
    try {
      user = await firebase.create({ email, displayName, password: 'Aa0!' + randomBytes(30).toString('base64url') });
    } catch (error) {
      if (error.code !== 'EMAIL_EXISTS') throw error;
      user = await firebase.lookup(email);
    }
  }
  if (!user?.localId || user.disabled) throw new Error('Tài khoản Firebase chưa sẵn sàng hoặc bị vô hiệu hóa.');
  const id = user.localId;
  const userPath = 'users/' + id;
  const previous = await firebase.get(userPath);
  if (previous && (previous.role?.stringValue !== 'admin' || !previous.enabled?.booleanValue)) {
    throw new Error('Hồ sơ đã có vai trò khác hoặc đang bị vô hiệu hóa.');
  }
  if (!previous) {
    const at = new Date().toISOString();
    const auditId = randomUUID();
    await firebase.commit([
      [userPath, { id, name: displayName, email, team: 'Quản trị', role: 'admin', enabled: true, createdAt: at }, true],
      ['auditLogs/' + auditId, { id: auditId, actor: 'bootstrap', action: 'admin.initialized', target: id, at, detail: '' }, true],
    ]);
  }
  console.log('Đã khởi tạo quản trị viên. Với tài khoản mới, dùng Quên mật khẩu để đặt mật khẩu qua email.');
} catch (error) {
  console.error('Khởi tạo thất bại:', error?.code ?? error?.message ?? 'Lỗi cấu hình Firebase.');
  process.exitCode = 1;
}
