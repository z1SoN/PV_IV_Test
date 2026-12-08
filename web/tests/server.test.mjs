import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('localhost server serves every required asset with correct types and stays inside dist', async () => {
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '18765' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Server exited before readiness'); }), new Promise((_, reject) => setTimeout(() => reject(new Error('Server startup timed out')), 5000).unref())]);
    for (const [file, type] of [['/waveform.js','text/javascript'], ['/wave-panel.js','text/javascript'], ['/debug-page.js','text/javascript'], ['/debug-connection.js','text/javascript'], ['/debug-values.js','text/javascript'], ['/en-protocol.js','text/javascript'], ['/debug.css','text/css'], ['/realtime-trend.js','text/javascript'], ['/', 'text/html'], ['/scan.html', 'text/html'], ['/style.css', 'text/css'], ['/scan-page.js','text/javascript'], ['/hardware-scan.js','text/javascript'], ['/load-connection.js','text/javascript'], ['/load-protocol.js','text/javascript'], ['/pv-model.js', 'text/javascript'], ['/protocol.js', 'text/javascript'], ['/hid-protocol.js', 'text/javascript'], ['/hid-transport.js', 'text/javascript'], ['/mark.svg', 'image/svg+xml']]) {
      const res = await fetch('http://127.0.0.1:18765' + file);
      assert.equal(res.status, 200, file);
      assert.ok(res.headers.get('content-type').startsWith(type), file);
      assert.equal(res.headers.get('permissions-policy'), 'hid=(self)');
      assert.ok((await res.text()).length > 30);
    }
    for (const [file,type] of [['/scan.css','text/css'],['/ui-motion.js','text/javascript'],['/chart-style.js','text/javascript']]) {
      const response=await fetch('http://127.0.0.1:18765'+file);
      assert.equal(response.status,200);
      assert.ok(response.headers.get('content-type').startsWith(type));
    }
    assert.equal((await fetch('http://127.0.0.1:18765/%2e%2e%2fpackage.json')).status, 403);
    assert.equal((await fetch('http://127.0.0.1:18765/missing')).status, 404);
    for (const removed of ['/monitor-history.html','/app.js','/storage.js']) {
      assert.equal((await fetch('http://127.0.0.1:18765'+removed)).status,404);
    }
  } finally { child.kill(); await once(child, 'exit'); }
});

test('independent learning example serves its own copied protocol modules and rejects other files', async () => {
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('../../examples/hid-webhid/', import.meta.url), env: { ...process.env, PORT: '18768' }, stdio: ['ignore','pipe','pipe'] });
  try {
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error('Example server failed');})]);
    for (const file of ['/', '/main.js', '/hid-protocol.js', '/hid-transport.js', '/protocol.js']) {
      const res=await fetch('http://127.0.0.1:18768'+file);
      assert.equal(res.status,200);assert.equal(res.headers.get('permissions-policy'),'hid=(self)');
      assert.ok((await res.text()).length>100);
    }
    assert.equal((await fetch('http://127.0.0.1:18768/README_CN.md')).status,404);
    assert.equal((await fetch('http://127.0.0.1:18768/%2e%2e%2fweb/package.json')).status,404);
  } finally { child.kill(); await once(child,'exit'); }
});
