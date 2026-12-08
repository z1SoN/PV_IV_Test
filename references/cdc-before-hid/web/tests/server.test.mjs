import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('localhost server serves every required asset with correct types and stays inside dist', async () => {
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '18765' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Server exited before readiness'); }), new Promise((_, reject) => setTimeout(() => reject(new Error('Server startup timed out')), 5000).unref())]);
    for (const [file, type] of [['/', 'text/html'], ['/style.css', 'text/css'], ['/app.js', 'text/javascript'], ['/protocol.js', 'text/javascript'], ['/storage.js', 'text/javascript'], ['/mark.svg', 'image/svg+xml']]) {
      const res = await fetch('http://127.0.0.1:18765' + file);
      assert.equal(res.status, 200, file);
      assert.ok(res.headers.get('content-type').startsWith(type), file);
      assert.equal(res.headers.get('permissions-policy'), 'serial=(self)');
      assert.ok((await res.text()).length > 30);
    }
    assert.equal((await fetch('http://127.0.0.1:18765/%2e%2e%2fpackage.json')).status, 403);
    assert.equal((await fetch('http://127.0.0.1:18765/missing')).status, 404);
  } finally { child.kill(); await once(child, 'exit'); }
});
