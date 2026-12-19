// Isolated end-to-end verification. Never uses the live service or a real Matrix account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { listenForFloor } from '../refAInery-noc/source/floor-hub.js';
import { listenForWebListeners } from '../refAInery-noc/source/web.js';
import { createPatStore } from '../refAInery-noc/source/pats.js';

const user = '@reader:matrix.test', bot = '@linebot:matrix.test', room = '!chat:matrix.test';

test('NOC authenticates, auto-joins a plain Matrix room, streams updates, and sends exactly one event', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'refainery-send-e2e-'));
  const config = join(dir, 'config'), runtime = join(dir, 'runtime');
  await Promise.all([config, runtime].map(path => mkdir(path, { mode: 0o700 })));
  const moduleKey = 'a'.repeat(64), pat = `rfn_${'e'.repeat(64)}`;
  const sent = [];
  let joined = false, announced = false, incoming = false, child;
  const matrix = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer fixture') { res.writeHead(401).end('{}'); return; }
    const path = new URL(req.url, 'http://127.0.0.1');
    const write = value => res.end(JSON.stringify(value));
    if (path.pathname.endsWith('/account/whoami')) return write({ user_id: user });
    const media = { type: 'm.sticker', event_id: '$sticker', origin_server_ts: 100, sender: bot,
      content: { body: 'fixture.png', url: 'mxc://matrix.test/fixture' } };
    const root = { type: 'm.room.message', event_id: '$root', origin_server_ts: 101, sender: bot,
      content: { msgtype: 'm.text', body: 'root :bear:', format: 'org.matrix.custom.html',
        formatted_body: 'root <img data-mx-emoticon src="mxc://matrix.test/fixture" alt=":bear:" />' } };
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
    if (req.method === 'POST' && decodeURIComponent(path.pathname) === `/_matrix/client/v3/join/${room}`) {
      joined = true;
      return write({ room_id: room });
    }
    if (path.pathname.endsWith('/sync')) {
      if (!path.searchParams.has('since')) return write({ next_batch: 'init', rooms: { invite: { [room]: {} } } });
      if (joined && !announced) {
        announced = true;
        return write({ next_batch: 'joined', rooms: { join: { [room]: {} } } });
      }
      if (incoming) {
        incoming = false;
        return write({ next_batch: 'incoming', rooms: { join: { [room]: { timeline: { events: [
          { type: 'm.room.message', sender: bot, event_id: '$incoming', content: { body: 'private fixture content' } },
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
  const mailBin = join(dir, 'fixture-himalaya.mjs');
  const mailConfig = join(dir, 'fixture-himalaya.toml');
  const mailLog = join(dir, 'fixture-himalaya.log');
  await writeFile(mailBin, await readFile(new URL('../refAInery-mess/tests/fixtures/himalaya-mail.mjs', import.meta.url)), { mode: 0o700 });
  await writeFile(mailConfig, mailLog, { mode: 0o600 });
  const values = {
    'mail.json': JSON.stringify({ executable: mailBin, config: mailConfig }),
    'module.key': moduleKey, 'matrix.token': 'fixture', 'matrix.json': JSON.stringify({
      base: `http://127.0.0.1:${matrix.address().port}`, sendUser: user, sendText: true,
    }),
  };
  await Promise.all(Object.entries(values).map(([file, content]) => writeFile(join(config, file), content, { mode: 0o600 })));
  child = spawn(process.execPath, [fileURLToPath(new URL('../refAInery-mess/source/main.mjs', import.meta.url))], { env: {
    ...process.env, REFAINERY_MESS_CONFIG_DIR: config, REFAINERY_MESS_STATE_DIR: join(dir, 'state'),
    REFAINERY_NOC_MODULE_PORT: String(hub.port), RUNTIME_DIRECTORY: runtime,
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
  await retry('/api/mess/conversations', body => body.conversations?.[0]?.provider === 'matrix' && body.conversations[0].sendText === true);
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
  const root = await read('event', { event: '$root' });
  assert.equal(root.text, 'root :bear:');
  assert.deepEqual(root.parts, [{ text: 'root ' }, { emoji: ':bear:', available: true }]);
  const inlinePath = `/api/mess/media?${query({ event: '$root', part: '1' })}`;
  assert.equal((await fetch(remote + inlinePath)).status, 401);
  const inlineResponse = await fetch(remote + inlinePath, { headers });
  assert.equal(inlineResponse.headers.get('content-type'), 'image/png');
  assert.equal(await inlineResponse.text(), 'fixture image bytes');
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
  const args = { id: room, text: 'fixture\n🙂', provider: 'matrix', account: 'primary', operationId };
  const send = base => fetch(base + '/api/mess/send', { method: 'POST', headers: {
    Origin: base, 'Content-Type': 'application/json', 'X-RefAInery-Request': 'mess-send',
  }, body: JSON.stringify(args) });
  assert.equal((await send(`http://127.0.0.1:${web.web.port}`)).status, 401);
  assert.equal((await (await send(origin)).json()).status, 'matrix-accepted');
  assert.equal((await send(origin)).status, 200);
  await retry(`/api/mess/send-status?${new URLSearchParams({ operationId })}`, body => body.status === 'matrix-accepted');
  assert.deepEqual(sent, [{ path: `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/send/m.room.message/${operationId}`,
    body: { msgtype: 'm.text', body: args.text } }]);
  // @relation(RF-SW-MAIL-001, RF-SW-MAIL-002, scope=range_start, role=Test)
  const mailURL = `${origin}/api/mess/mail`;
  const get = async (action, input = {}) => {
    const res = await fetch(`${mailURL}/${action}?${new URLSearchParams(input)}`);
    assert.equal(res.status, 200);
    return res.json();
  };
  const post = async (action, input) => {
    const res = await fetch(mailURL, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
      'X-refAInery-request': 'mess-mail' }, body: JSON.stringify({ action, ...input }) });
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.deepEqual((await get('accounts')).accounts.map(x => x.name), ['first', 'second']);
  const account = 'second', mailbox = 'second/inbox', id = '17';
  assert.equal((await get('mailboxes', { account })).mailboxes[0].id, mailbox);
  assert.equal((await get('list', { account, mailbox })).messages[0].id, id);
  assert.equal((await get('read', { account, mailbox, id })).text, 'Body for second');
  assert.equal((await get('thread', { account, id })).messages[0].mailbox, mailbox);
  const reply = { mailbox, id };
  const form = { account, to: 'alice@example.test', cc: 'copy@example.test', bcc: 'blind@example.test', subject: 'Fixture', body: 'こんにちは 👋' };
  assert.equal((await post('draft', { account, reply })).subject, 'Re: Fixture email');
  const attachmentName = 'outbound-fixture.txt', attachmentBody = 'outbound fixture bytes';
  for (const input of [{ ...form, attachments: [{ name: attachmentName, data: Buffer.from(attachmentBody).toString('base64') }] },
    { ...form, reply }]) {
    const { token, preview } = await post('review', input);
    assert.equal(preview.bcc[0].email, form.bcc);
    if (input.attachments) {
      const staged = await readdir(runtime);
      assert.equal(staged.length, 1);
      assert.equal(await readFile(join(runtime, staged[0], attachmentName), 'utf8'), attachmentBody);
    }
    assert.equal((await post('queue', { token })).status, 'queued');
    assert.equal((await post('queue', { token })).status, 'queued');
    assert.deepEqual(await readdir(runtime), []);
  }
  const writes = (await readFile(mailLog, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(writes.length, 2);
  for (const write of writes) {
    assert.equal(write.account, account);
    assert.equal(write.save, 'second/sent');
    for (const key of ['to', 'cc', 'bcc', 'body']) assert.equal(write[key], form[key]);
  }
  assert.equal(writes[0].subcommand, 'compose');
  assert.equal(writes[1].subcommand, 'reply');
  assert.equal(writes[1].mailbox, mailbox);
  assert.equal(writes[1].id, id);
  // @relation(RF-SW-MAIL-001, RF-SW-MAIL-002, scope=range_end)

  const target = { account, mailbox, id };
  const search = await get('search', { account, mailbox, field: 'body', query: 'indexed' });
  assert.equal(search.messages[0].id, id);
  assert.equal(search.coverage.bodiless, 1);
  assert.match((await get('content', { ...target, format: 'html' })).html, /Body for second/);
  const download = part => fetch(`${mailURL}/attachment?${new URLSearchParams({ ...target, part })}`);
  const attachment = await download('2');
  assert.equal(attachment.status, 200);
  assert.match(attachment.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual([...new Uint8Array(await attachment.arrayBuffer())], [0, 1, 2]);
  assert.equal((await download('3')).status, 413);
  assert.equal((await post('flag', { ...target, flag: 'seen', value: true })).status, 'queued');
  assert.equal((await post('move', { ...target, role: 'trash' })).status, 'queued');
});
