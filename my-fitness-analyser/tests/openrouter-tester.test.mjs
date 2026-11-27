import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('playground logs and preserves send errors after a page refresh', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'openrouter-tester-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const script = fileURLToPath(new URL('../scripts/openrouter-tester.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, String(port)], {
    cwd, env: { ...process.env, PLAYGROUND_LAN_IP: '127.0.0.1' }
  });
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  try {
    const started = once(child.stdout, 'data');
    await Promise.race([started, exited.then(() => Promise.reject(new Error(stderr)))]);
    const origin = 'http://127.0.0.1:' + port;
    const response = await fetch(origin + '/api/send', {
      method: 'POST', headers: { origin, 'x-openrouter-tester': '1' }, body: '{broken'
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Enter valid JSON.' });
    const file = join(cwd, '.last-openrouter-run.json');
    const saved = await readFile(file, 'utf8');
    const diagnostic = JSON.parse(saved);
    assert.equal(diagnostic.status, 400);
    assert.match(diagnostic.error.stack, /Enter valid JSON\./);
    await fetch(origin).then(result => result.text());
    assert.equal(await readFile(file, 'utf8'), saved);
    assert.match(stderr, /\[openrouter-tester\].*Enter valid JSON/);
  } finally {
    child.kill();
    await exited;
    await rm(join(cwd, '.last-openrouter-run.json'), { force: true });
    await rmdir(cwd);
  }
});
