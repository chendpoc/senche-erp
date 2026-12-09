// Keep both the supplied password and document contents off argv and out of logs.
import { readFileSync } from 'node:fs';
import { withDemoSession } from './postgres.mts';
import { verifier, actorId } from '../../cloudfunctions/sencheWarehouse/admin/demo-password.ts';
async function main() {
  const mode = process.argv[2];
  if (!['set', 'off'].includes(mode)) throw Error('使用 set（从标准输入读取演示密码）或 off');
  const next = mode === 'set' ? await verifier(readFileSync(0, 'utf8').replace(/\r?\n$/, '')) : '';
  await withDemoSession(async session => {
    const doc = await session.read();
    const data = JSON.parse(doc.payload);
    const member = data.state.users.find((row: { id: string }) => row.id === actorId);
    if (
      next &&
      (Object.values(data.members).includes(actorId) ||
        (member && (member.role !== 'buyer' || !member.active)))
    )
      throw Error('演示身份冲突或已被停用');
    if (next && !member)
      data.state.users.push({ id: actorId, name: '网页演示', role: 'buyer', active: true });
    if (next) data.webDemoVerifier = next;
    else delete data.webDemoVerifier;
    for (const [key, value] of Object.entries(data.webAccess || {})) {
      if ((value as { kind: string }).kind === 'demo') delete data.webAccess[key];
    }
    const payload = JSON.stringify(data);
    await session.commit(doc, payload);
    if ((JSON.parse((await session.read()).payload).webDemoVerifier || '') === next) {
      console.log(next ? '演示密码已设置' : '演示密码已关闭');
      return;
    }
    throw Error('修改后回读不一致');
  });
}
main().catch(() => {
  console.error('演示密码配置失败，请核对云端权限、演示身份和仓库版本');
  process.exitCode = 1;
});
