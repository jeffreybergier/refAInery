// Isolated end-to-end verification. Never uses the live service or a real Matrix account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { listenForFloor } from '../refAInery-noc/source/floor-hub.js';
import { listenForWebListeners } from '../refAInery-noc/source/web.js';
import { createPatStore } from '../refAInery-noc/source/pats.js';

const user = '@reader:matrix.test', bot = '@linebot:matrix.test', room = '!chat:matrix.test';

test('NOC authenticates, streams MESS updates, and sends exactly one event with a trusted receipt', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'refainery-send-e2e-'));
  const config = join(dir, 'config');
  await mkdir(config, { mode: 0o700 });
  const moduleKey = 'a'.repeat(64), pat = `rfn_${'e'.repeat(64)}`;
  const sent = [];
  let statusSent = false, incoming = false, child;
  const matrix = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer fixture') { res.writeHead(401).end('{}'); return; }
    const path = new URL(req.url, 'http://127.0.0.1');
    const write = value => res.end(JSON.stringify(value));
    if (path.pathname.endsWith('/account/whoami')) return write({ user_id: user });
    const media = { type: 'm.sticker', event_id: '$sticker', origin_server_ts: 100, sender: bot,
      content: { body: 'fixture.png', url: 'mxc://matrix.test/fixture' } };
    const root = { type: 'm.room.message', event_id: '$root', origin_server_ts: 101, sender: bot,
      content: { msgtype: 'm.text', body: 'root' } };
    const childEvent = { ...root, event_id: '$thread', origin_server_ts: 102,
      content: { ...root.content, 'm.relates_to': { rel_type: 'm.thread', event_id: '$root' } } };
    if (path.pathname.endsWith('/messages')) return write({ chunk: [childEvent, root, media] });
    if (path.pathname.endsWith('/event/%24sticker')) return write(media);
    if (path.pathname.endsWith('/event/%24root')) return write(root);
    if (path.pathname.endsWith('/relations/%24root/m.thread')) return write({ chunk: [childEvent] });
    if (path.pathname === '/_matrix/client/v1/media/download/matrix.test/fixture') {
      res.setHeader('Content-Type', 'image/png');
      return res.end('fixture image bytes');
    }
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      sent.push({ path: path.pathname, body: JSON.parse(Buffer.concat(chunks).toString()) });
      return write({ event_id: '$fixture-message' });
    }
    if (path.pathname.endsWith('/sync')) {
      if (!path.searchParams.has('since')) return write({ next_batch: 'init', rooms: { join: { [room]: { state: { events: [
        { type: 'm.bridge', state_key: 'bridge', sender: bot, content: { protocol: { id: 'line' }, channel: { id: 'fixture' } } },
      ] } } } } });
      if (incoming) {
        incoming = false;
        return write({ next_batch: 'incoming', rooms: { join: { [room]: { timeline: { events: [
          { type: 'm.room.message', sender: bot, event_id: '$incoming', content: { body: 'private fixture content' } },
        ] } } } } });
      }
      if (sent.length && !statusSent) {
        statusSent = true;
        return write({ next_batch: 'receipt', rooms: { join: { [room]: { timeline: { events: [
          { type: 'com.beeper.message_send_status', sender: bot, content: { status: 'SUCCESS',
            'm.relates_to': { rel_type: 'm.reference', event_id: '$fixture-message' } } },
        ] } } } } });
      }
      return write({ next_batch: 'idle' });
    }
    res.writeHead(404).end('{}');
  });
  await new Promise(resolve => matrix.listen(0, '127.0.0.1', resolve));
  const hub = await listenForFloor({ port: 0, key: 'b'.repeat(64), modules: { mess: moduleKey } });
  const pats = createPatStore(() => [pat]);
  await pats.refresh();
  const web = await listenForWebListeners({ hub, pats, port: 0, localPort: 0 });
  t.after(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
    await web.close(); await hub.close(); pats.close();
    matrix.closeAllConnections(); await new Promise(resolve => matrix.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const values = {
    'module.key': moduleKey, 'matrix.token': 'fixture', 'matrix.json': JSON.stringify({
      base: `http://127.0.0.1:${matrix.address().port}`, sendUser: user,
      sources: [{ provider: 'line', account: 'primary', sender: bot, protocol: 'line', sendText: true }],
    }),
  };
  await Promise.all(Object.entries(values).map(([file, content]) => writeFile(join(config, file), content, { mode: 0o600 })));
  child = spawn(process.execPath, [fileURLToPath(new URL('../refAInery-mess/source/main.mjs', import.meta.url))], { env: {
    ...process.env, REFAINERY_MESS_CONFIG_DIR: config, REFAINERY_MESS_STATE_DIR: join(dir, 'state'),
    REFAINERY_NOC_MODULE_PORT: String(hub.port),
  }, stdio: ['ignore', 'ignore', 'inherit'] });
  const origin = `http://127.0.0.1:${web.local.port}`;
  const headers = { Authorization: `Bearer ${pat}` };
  const retry = async (path, matches) => {
    for (let n = 0; n < 60; n++) {
      const response = await fetch(origin + path, { headers });
      if (matches(await response.json())) return;
      await delay(100);
    }
    assert.fail(`Timed out waiting for ${path.split('?')[0]}`);
  };
  await retry('/api/mess/conversations', body => body.conversations?.[0]?.sendText === true);
  // @relation(RF-SYST-MATRIX-001, RF-SYST-MATRIX-002, scope=range_start, role=Test)
  const remote = `http://127.0.0.1:${web.web.port}`;
  const query = (params = {}) => new URLSearchParams({ id: room, ...params });
  const read = async (route, params) => (await fetch(`${origin}/api/mess/${route}?${query(params)}`)).json();
  const history = await read('history');
  assert.deepEqual(history.messages.map(x => x.id), ['$sticker', '$root', '$thread']);
  assert.deepEqual(history.messages[0].media, { kind: 'sticker', name: 'fixture.png', available: true });
  assert.equal(history.messages[2].threadRoot, '$root');
  const mediaPath = `/api/mess/media?${query({ event: '$sticker' })}`;
  assert.equal((await fetch(remote + mediaPath)).status, 401);
  const mediaResponse = await fetch(remote + mediaPath, { headers });
  assert.equal(mediaResponse.headers.get('content-type'), 'image/png');
  assert.equal(await mediaResponse.text(), 'fixture image bytes');
  assert.equal((await read('event', { event: '$root' })).text, 'root');
  assert.deepEqual((await read('relations', { event: '$root', kind: 'thread' })).items.map(x => x.id), ['$thread']);
  // @relation(RF-SYST-MATRIX-001, RF-SYST-MATRIX-002, scope=range_end)
  for (const listener of [web.local, web.web]) {
    const url = `http://127.0.0.1:${listener.port}/api/mess/events`;
    assert.equal((await fetch(url, { method: 'HEAD' })).status, listener === web.local ? 200 : 401);
    assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://elsewhere.test' } })).status, 403);
  }
  const abort = new AbortController();
  t.after(() => abort.abort());
  const stream = await fetch(`${origin}/api/mess/events`, { signal: abort.signal });
  assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /event: changed\ndata: \{\}/);
  incoming = true;
  let notification = '';
  while (!notification.includes(room)) {
    const frame = await reader.read();
    assert.equal(frame.done, false);
    notification += frame.value;
  }
  assert.match(notification, /event: changed/);
  assert.doesNotMatch(notification, /private fixture content/);
  abort.abort();
  const operationId = `${Date.now()}-${randomUUID()}`;
  const args = { id: room, text: 'fixture\n🙂', provider: 'line', account: 'primary', operationId };
  const send = base => fetch(base + '/api/mess/send', { method: 'POST', headers: {
    Origin: base, 'Content-Type': 'application/json', 'X-RefAInery-Request': 'mess-send',
  }, body: JSON.stringify(args) });
  assert.equal((await send(`http://127.0.0.1:${web.web.port}`)).status, 401);
  assert.equal((await (await send(origin)).json()).status, 'matrix-accepted');
  assert.equal((await send(origin)).status, 200);
  await retry(`/api/mess/send-status?${new URLSearchParams({ operationId })}`, body => body.status === 'provider-accepted');
  assert.deepEqual(sent, [{ path: `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/send/m.room.message/${operationId}`,
    body: { msgtype: 'm.text', body: args.text } }]);
});
