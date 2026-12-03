// Cấp vai trò cho tài khoản đầu tiên (bootstrap admin). Dùng: pnpm core promote <username> <user|moderator|admin>
// Ghi audit log với actor_id NULL. Người được cấp vai trò vẫn phải bật 2FA mới dùng được /admin.
import { Client } from 'pg';
import { loadEnv } from '../config/env';

async function main() {
  const [username, role] = process.argv.slice(2);
  if (!username || !['user', 'moderator', 'admin'].includes(role)) {
    console.error('Cách dùng: pnpm core promote <username> <user|moderator|admin>');
    process.exit(2);
  }
  const c = new Client({ connectionString: loadEnv().DATABASE_URL });
  await c.connect();
  try {
    await c.query('BEGIN');
    const r = await c.query('SELECT id, role FROM users WHERE username = $1 FOR UPDATE', [username.toLowerCase()]);
    if (!r.rowCount) throw new Error(`Không có user "${username}"`);
    const { id, role: from } = r.rows[0];
    await c.query('UPDATE users SET role = $2, token_version = token_version + 1, updated_at = now() WHERE id = $1', [id, role]);
    await c.query(
      `INSERT INTO audit_logs (actor_id, action, target_type, target_id, metadata) VALUES (NULL, 'user.role_changed', 'user', $1, $2)`,
      [id, JSON.stringify({ from, to: role, via: 'cli' })],
    );
    await c.query('COMMIT');
    console.log(`${username}: ${from} -> ${role}`);
  } catch (e) {
    await c.query('ROLLBACK');
    console.error((e as Error).message);
    process.exit(1);
  } finally {
    await c.end();
  }
}
main();
