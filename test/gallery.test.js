import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const project = fileURLToPath(new URL('../', import.meta.url));
let storage;
let child;
let origin;
const event = 'example';
const stamp = Date.UTC(2026, 9, 1);

async function fixture(relative, files, time = stamp) {
  const dir = path.join(storage, relative);
  await fs.mkdir(dir, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(dir, name);
    await fs.writeFile(file, contents);
    await fs.utimes(file, time / 1000, time / 1000);
  }
}

before(async () => {
  storage = await fs.mkdtemp(path.join(os.tmpdir(), 'photobooth-gallery-test-'));
  // More than the decorative wall's limit. Vary file times to verify sorting.
  for (let i = 0; i < 125; i++) {
    await fixture(`${event}/photo${String(i).padStart(3, '0')}`, {
      'strip.jpg': `strip ${i}`, 'thumb.jpg': `thumbnail ${i}`, 'replay.gif': `GIF89a ${i}`,
    }, stamp + i * 1000);
  }
  await fixture(`${event}/no-thumb`, { 'strip.jpg': 'full strip without thumbnail' });
  await fixture(`${event}/no--gifs`, { 'strip.jpg': 'photo only', 'replay.gif': '' });
  await fixture(`${event}/emptydir`, {});
  await fixture(`${event}/gif-only`, { 'replay.gif': 'GIF89a', 'thumb.jpg': 'thumbnail' });
  await fixture(`${event}/zero-jpg`, { 'strip.jpg': '', 'thumb.jpg': 'thumbnail' });
  await fixture(`${event}/tmp-only`, { '.strip.jpg.upload': 'in-progress strip' });
  await fixture(`${event}/invalid-session-id`, { 'strip.jpg': 'invalid id' });
  await fixture('other-event/oldphoto', { 'strip.jpg': 'other event photo' });
  await fixture('legacyp1', { 'strip.jpg': 'legacy photo' });
  await fs.symlink(path.join(storage, 'other-event/oldphoto'), path.join(storage, event, 'link-dir'));
  await fixture(`${event}/linkfile`, {});
  await fs.symlink(path.join(storage, 'legacyp1/strip.jpg'), path.join(storage, event, 'linkfile/strip.jpg'));

  child = spawn(process.execPath, ['server.js'], {
    cwd: project,
    env: { PATH: process.env.PATH, PORT: '0', EVENT: event, DATA_DIR: storage, RETENTION_DAYS: '0', BOOTH_TOKEN: 'fixture-booth-token' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  origin = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 10000);
    child.once('error', reject);
    child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${output}`)); });
    child.stderr.on('data', (data) => { output += data; });
    child.stdout.on('data', (data) => {
      output += data;
      const match = output.match(/listening on :(\d+)/);
      if (match) { clearTimeout(timeout); resolve(`http://127.0.0.1:${match[1]}`); }
    });
  });
});

after(async () => {
  if (child && child.exitCode === null) {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  if (storage) await fs.rm(storage, { recursive: true, force: true });
});

test('public gallery includes every saved current-event strip, newest first', async () => {
  const response = await fetch(`${origin}/api/gallery`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { items } = await response.json();
  assert.equal(items.length, 127);
  assert.equal(items[0].id, 'photo124');
  assert.ok(items.some((item) => item.id === 'photo000'));
  assert.ok(items.some((item) => item.id === 'no-thumb'));
  assert.equal(items.find((item) => item.id === 'no--gifs').gifUrl, null);
  assert.equal(items[0].stripUrl, '/s/photo124/strip.jpg');
  assert.equal(items[0].gifUrl, '/s/photo124/replay.gif');
  assert.equal(items[0].guestUrl, '/s/photo124');
  for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].uploadedAt >= items[i].uploadedAt);
  const excluded = ['oldphoto', 'legacyp1', 'emptydir', 'gif-only', 'zero-jpg', 'tmp-only', 'invalid-session-id', 'link-dir', 'linkfile'];
  assert.ok(items.every((item) => !excluded.includes(item.id)));
});

test('thumbnails use the small file and fall back to the full strip', async () => {
  for (const [id, expected] of [['photo124', 'thumbnail 124'], ['no-thumb', 'full strip without thumbnail']]) {
    const response = await fetch(`${origin}/api/gallery/${id}/thumbnail`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    assert.equal(await response.text(), expected);
  }
});

test('thumbnail route never falls back to legacy or another event and validates IDs', async () => {
  for (const id of ['oldphoto', 'legacyp1', 'emptydir', 'gif-only', 'zero-jpg', 'missing1', 'bad', '%2e%2e%2f', 'link-dir', 'linkfile']) {
    assert.equal((await fetch(`${origin}/api/gallery/${id}/thumbnail`)).status, 404, id);
  }
  assert.equal((await fetch(`${origin}/api/gallery`, { method: 'POST' })).status, 404);
});

test('download-page links resolve to matching photo and GIF with admin still gated', async () => {
  const page = await fetch(`${origin}/s/photo124`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.includes('/s/photo124/strip.jpg'));
  assert.ok(html.includes('/s/photo124/replay.gif'));
  assert.equal(await (await fetch(`${origin}/s/photo124/strip.jpg`)).text(), 'strip 124');
  assert.equal(await (await fetch(`${origin}/s/photo124/replay.gif`)).text(), 'GIF89a 124');
  assert.equal((await fetch(`${origin}/admin/manifest.json`)).status, 404);
});

test('new uploads appear without a thumbnail; later GIFs update without reordering the strip', async () => {
  const created = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Authorization: 'Bearer fixture-booth-token' } });
  const { id, writeToken } = await created.json();
  const list = async () => (await (await fetch(`${origin}/api/gallery`)).json()).items;
  assert.ok(!(await list()).some((item) => item.id === id));
  const put = (name, body) => fetch(`${origin}/api/session/${id}/${name}`, {
    method: 'PUT', body, headers: { Authorization: `Bearer ${writeToken}` },
  });
  assert.equal((await put('strip.jpg', 'new strip')).status, 200);
  const first = (await list()).find((item) => item.id === id);
  assert.equal(first.gifUrl, null);
  assert.equal(await (await fetch(`${origin}${first.thumbnailUrl}`)).text(), 'new strip');
  assert.equal((await put('replay.gif', 'GIF89a new replay')).status, 200);
  const updated = (await list()).find((item) => item.id === id);
  assert.equal(updated.uploadedAt, first.uploadedAt);
  assert.equal(updated.gifUrl, `/s/${id}/replay.gif`);
  assert.equal((await put('thumb.jpg', 'small thumbnail')).status, 200);
  assert.equal(await (await fetch(`${origin}${first.thumbnailUrl}`)).text(), 'small thumbnail');
  assert.deepEqual((await fs.readdir(path.join(storage, event, id))).sort(), ['.delivery.json', 'replay.gif', 'strip.jpg', 'thumb.jpg']);
  const wall = await (await fetch(`${origin}/api/wall`)).json();
  assert.ok(wall.items.length <= 120);
  assert.ok(wall.items.every((item) => !('id' in item)));
});

test('a retained list entry whose session was removed returns a normal 404', async () => {
  await fixture(`${event}/removed1`, { 'strip.jpg': 'temporary strip' });
  const { items } = await (await fetch(`${origin}/api/gallery`)).json();
  const item = items.find((entry) => entry.id === 'removed1');
  await fs.rm(path.join(storage, event, 'removed1'), { recursive: true });
  assert.equal((await fetch(`${origin}${item.thumbnailUrl}`)).status, 404);
  assert.equal((await fetch(`${origin}${item.stripUrl}`)).status, 404);
});
