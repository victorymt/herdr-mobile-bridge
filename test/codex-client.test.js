import assert from 'node:assert/strict';
import { getEventListeners, once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocketServer } from 'ws';

import { CodexClient } from '../src/codex-client.js';

const FIRST = '01234567-89ab-7cde-8123-456789abcdef';
const SECOND = '01234567-89ab-7cde-8123-456789abcdee';
const THIRD = '01a287d4-f825-7442-97ba-ba18d204819a';
const CWD = '/test/工作区';
const thread = (id) => ({ id, ephemeral: false, cwd: CWD, source: 'vscode', parentThreadId: null, status: { type: 'idle' } });
const turns = (id) => [
  { id: 'last', items: [{ type: 'agentMessage', text: `中文🙂 ${id}` }] },
  { id: 'first', items: [{ type: 'userMessage', content: [{ type: 'text', text: '你好' }] }] },
];

async function mockDaemon(t, intercept) {
  const directory = await mkdtemp(join(tmpdir(), 'codex-client-'));
  const socketPath = join(directory, 'test: #套接字.sock');
  const server = http.createServer();
  const daemon = new WebSocketServer({ server });
  const connections = [];
  t.after(async () => {
    for (const client of daemon.clients) client.terminate();
    daemon.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  daemon.on('connection', (socket, request) => {
    const messages = [];
    connections.push({ messages, path: request.url });
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      messages.push(message);
      if (intercept?.(message, socket)) return;
      const { id, method, params } = message;
      if (method === 'initialized') return;
      let result;
      if (method === 'initialize') result = { userAgent: 'test' };
      if (method === 'thread/loaded/list') result = { data: [FIRST, SECOND, THIRD], nextCursor: null };
      if (method === 'thread/read') result = { thread: thread(params.threadId) };
      if (method === 'thread/turns/list') result = { data: turns(params.threadId), nextCursor: 'private' };
      socket.send(JSON.stringify({ id, result }));
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  return { directory, socketPath, connections };
}

test('Codex resolves the daemon control socket symlink under CODEX_HOME', async (t) => {
  const { directory, socketPath } = await mockDaemon(t);
  const control = join(directory, 'app-server-control');
  await mkdir(control);
  const link = join(control, 'app-server-control.sock');
  await symlink(socketPath, link);
  const home = process.env.CODEX_HOME;
  let client;
  try {
    process.env.CODEX_HOME = directory;
    client = new CodexClient();
  } finally {
    if (home === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = home;
  }
  assert.equal(client.socketPath, link);
  assert.deepEqual(await client.readConversation(FIRST), { thread: thread(FIRST), turns: turns(FIRST) });
});

test('Codex reads use isolated local connections and keep legacy summaries without turn IDs', async (t) => {
  const { socketPath, connections } = await mockDaemon(t, ({ id, method }, socket) => {
    if (method === 'thread/read') {
      socket.send(JSON.stringify({ method: 'thread/status/changed', params: {} }));
      socket.send(JSON.stringify({ id, method: 'item/commandExecution/requestApproval', params: {} }));
    }
  });
  const client = new CodexClient({ socketPath });
  const controller = new AbortController();
  const ids = [FIRST, SECOND];
  const results = await Promise.all(ids.map((id) => client.readConversation(id, { signal: controller.signal })));
  assert.deepEqual(results, ids.map((id) => ({ thread: thread(id), turns: turns(id) })));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal(connections.length, 2);
  for (const { messages, path } of connections) {
    assert.equal(path, '/');
    assert.deepEqual(messages.map(({ method }) => method), [
      'initialize', 'initialized', 'thread/loaded/list', 'thread/read', 'thread/turns/list',
    ]);
    assert.equal(messages[0].params.capabilities.experimentalApi, false);
    assert.deepEqual(messages[1], { method: 'initialized' });
    assert.deepEqual(messages[2].params, { limit: 512 });
    const { threadId } = messages[3].params;
    assert.deepEqual(messages[3].params, { threadId, includeTurns: false });
    assert.deepEqual(messages[4].params, { threadId, limit: 8, sortDirection: 'desc', itemsView: 'summary' });
  }
});

test('Codex resolves a unique native title prefix before reading the full active thread', async (t) => {
  const metadata = { ...thread(THIRD), status: { type: 'active', activeFlags: [] } };
  const { socketPath, connections } = await mockDaemon(t, ({ method, id }, socket) => {
    if (method !== 'thread/read') return;
    socket.send(JSON.stringify({ id, result: { thread: metadata } }));
    return true;
  });
  const client = new CodexClient({ socketPath });
  const result = await client.readConversation('01a287d4-f825-7442-97ba-ba18d', { cwd: CWD });
  assert.deepEqual(result, { thread: metadata, turns: turns(THIRD) });
  const messages = connections[0].messages;
  assert.equal(messages[3].params.threadId, THIRD);
  assert.equal(messages[4].params.threadId, THIRD);
});

test('only the first-message response for the verified idle thread means an empty conversation', async (t) => {
  const fresh = { ...thread(THIRD), preview: '' };
  const firstMessage = {
    code: -32600,
    message: `thread ${THIRD} is not materialized yet; thread/turns/list is unavailable before first user message`,
  };
  let metadata = fresh;
  let error = firstMessage;
  const { socketPath, connections } = await mockDaemon(t, ({ method, id }, socket) => {
    if (method === 'thread/read') socket.send(JSON.stringify({ id, result: { thread: metadata } }));
    else if (method === 'thread/turns/list') socket.send(JSON.stringify({ id, error }));
    else return;
    return true;
  });
  const client = new CodexClient({ socketPath });
  const read = () => client.readConversation(THIRD.slice(0, 29), { cwd: CWD });
  assert.deepEqual(await read(), { thread: fresh, turns: [] });
  assert.equal(connections[0].messages.at(-1).params.itemsView, 'summary');
  for ([metadata, error] of [
    [fresh, { ...firstMessage, code: -32602 }],
    [fresh, { ...firstMessage, message: 'private-error' }],
    [fresh, { ...firstMessage, message: firstMessage.message.replace(THIRD, FIRST) }],
    [{ ...fresh, preview: 'existing conversation' }, firstMessage],
    [{ ...fresh, status: { type: 'active', activeFlags: [] } }, firstMessage],
  ]) await assert.rejects(read(), { message: 'codex_protocol' });
});

test('Codex never reads metadata with missing, ambiguous, truncated or malformed loaded IDs', async (t) => {
  let page;
  const { socketPath, connections } = await mockDaemon(t, ({ method, id }, socket) => {
    if (method !== 'thread/loaded/list') return;
    socket.send(JSON.stringify({ id, result: page }));
    return true;
  });
  const client = new CodexClient({ socketPath });
  const tooMany = Array.from({ length: 512 }, (_, i) => `${SECOND.slice(0, -4)}${i.toString(16).padStart(4, '0')}`);
  const cases = [
    [FIRST, { data: [], nextCursor: null }],
    [FIRST, { data: [SECOND], nextCursor: null }],
    [FIRST.slice(0, 29), { data: [FIRST, SECOND], nextCursor: null }],
    [THIRD.slice(0, 29), { data: [FIRST], nextCursor: null }],
    [FIRST, { data: [FIRST], nextCursor: 'partial' }],
    [FIRST, { data: [FIRST] }],
    [FIRST, { data: [FIRST, FIRST], nextCursor: null }],
    [FIRST, { data: [FIRST, 'bad id'], nextCursor: null }],
    [FIRST, { data: [FIRST, 123], nextCursor: null }],
    [FIRST, { data: FIRST, nextCursor: null }],
    [THIRD, { data: [THIRD, ...tooMany], nextCursor: null }],
  ];
  for (const [id, result] of cases) {
    page = result;
    await assert.rejects(client.readConversation(id), { code: 'codex_protocol' });
  }
  assert.equal(connections.length, cases.length);
  for (const { messages } of connections) {
    assert.deepEqual(messages.map(({ method }) => method), ['initialize', 'initialized', 'thread/loaded/list']);
  }
});

test('Codex validates the loaded thread identity, type, state and exact directory before requesting turns', async (t) => {
  let override;
  const { socketPath, connections } = await mockDaemon(t, ({ method, id }, socket) => {
    if (method !== 'thread/read') return;
    socket.send(JSON.stringify({ id, result: { thread: { ...thread(FIRST), ...override } } }));
    return true;
  });
  const client = new CodexClient({ socketPath });
  const cases = [
    { id: SECOND }, { ephemeral: true }, { ephemeral: undefined }, { parentThreadId: SECOND },
    { cwd: '/test' }, { cwd: `${CWD}/` }, { cwd: undefined },
    { source: { subagent: 'review' } }, { source: { subAgent: 'compact' } }, { source: 'subAgent' },
    { attachedToThreadId: SECOND }, { threadSource: 'subAgent' }, { canAcceptDirectInput: false },
    { status: { type: 'active', activeFlags: ['waitingOnApproval'] } },
    { status: { type: 'active', activeFlags: ['waitingOnUserInput'] } },
    { status: { type: 'active' } }, { status: { type: 'active', activeFlags: ['unknown'] } },
    { status: { type: 'notLoaded' } }, { status: { type: 'systemError' } }, { status: undefined },
  ];
  for (override of cases) await assert.rejects(client.readConversation(FIRST, { cwd: CWD }), { code: 'codex_protocol' });
  assert.equal(connections.length, cases.length);
  assert.ok(connections.every(({ messages }) => messages.at(-1).method === 'thread/read'));
});

test('Codex rejects invalid frames, RPC failures, oversized pages and early closes without disclosing their details', async (t) => {
  const replies = [
    (socket) => socket.send('private-invalid-json'),
    (socket) => socket.send(Buffer.from('private-binary')),
    (socket, id) => socket.send(JSON.stringify({ id, error: { message: 'private-data' } })),
    (socket, id) => socket.send(JSON.stringify({ id: id + 1, result: { data: [] } })),
    (socket, id) => socket.send(JSON.stringify({ id, result: { data: [null] } })),
    (socket, id) => socket.send(JSON.stringify({ id, result: { data: Array(9).fill({ items: [] }) } })),
    (socket, id) => socket.send(JSON.stringify({ id, result: { data: [], private: '🙂'.repeat(200) } })),
    (socket) => socket.close(1011, 'private-close'),
  ];
  let reply;
  const { socketPath, connections } = await mockDaemon(t, ({ method, id }, socket) => {
    if (method !== 'thread/turns/list') return;
    reply(socket, id);
    return true;
  });
  const client = new CodexClient({ socketPath, maxPayloadBytes: 512 });
  for (reply of replies) {
    await assert.rejects(client.readConversation(FIRST), (error) => {
      assert.match(error.message, /^codex_(protocol|unavailable)$/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
  assert.equal(connections.length, replies.length);
  assert.ok(connections.every(({ messages }) => messages.at(-1).method === 'thread/turns/list'));
});

test('Codex reads stop on cancellation or timeout and remove abort listeners', async (t) => {
  const controller = new AbortController();
  const { socketPath, connections } = await mockDaemon(t, ({ method }) => {
    if (method !== 'thread/read') return;
    controller.abort(new Error('private reason'));
    return true;
  });
  const client = new CodexClient({ socketPath });
  const { signal } = controller;
  for (let i = 0; i < 2; i++) {
    await assert.rejects(client.readConversation(FIRST, { signal }), {
      name: 'AbortError', message: 'Codex read cancelled',
    });
    assert.equal(getEventListeners(signal, 'abort').length, 0);
  }
  assert.equal(connections.length, 1);
  const opening = new AbortController();
  const pending = client.readConversation(FIRST, { signal: opening.signal });
  opening.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(getEventListeners(opening.signal, 'abort').length, 0);
  const impatient = new CodexClient({ socketPath, timeoutMs: 50 });
  await assert.rejects(impatient.readConversation(FIRST), { code: 'codex_timeout' });
  assert.ok(connections.every(({ messages }) => messages.every(({ method }) => method !== 'thread/turns/list')));
});

test('Codex client refuses remote addresses, invalid bounds, invalid IDs and missing local sockets', async (t) => {
  const { socketPath, connections } = await mockDaemon(t);
  for (const options of [
    { socketPath: 'ws://localhost:8080/' },
    { socketPath: `${socketPath}\0other` },
    { socketPath: `${socketPath}${'长'.repeat(50)}` },
    { socketPath: `${socketPath}-missing` },
    { socketPath, timeoutMs: 0 },
    { socketPath, maxPayloadBytes: 2 ** 31 },
  ]) {
    await assert.rejects(new CodexClient(options).readConversation(FIRST), { message: 'codex_unavailable' });
  }
  const client = new CodexClient({ socketPath });
  const prefix = THIRD.slice(0, 29);
  for (const id of [
    'file:///fake', null, 0, THIRD.slice(0, 28), THIRD.slice(0, 30), `${prefix}...`, `${prefix}…`,
    prefix.replace('-7442-', '-4442-'), prefix.replace('-97ba-', '-17ba-'), `${THIRD} `, `${prefix}\n`,
  ]) {
    await assert.rejects(client.readConversation(id), { code: 'codex_protocol' });
  }
  await assert.rejects(client.readConversation(FIRST, { cwd: '' }), { code: 'codex_protocol' });
  assert.equal(connections.length, 0);
});

test('only the newest matching turn is read in detail, with no duplicate history', async (t) => {
  const summary = { id: 'new', itemsView: 'summary', status: 'inProgress', items: [] };
  const latest = { ...summary, itemsView: 'full', items: [{ type: 'agentMessage', phase: 'commentary', text: '进展' }] };
  const metadata = { ...thread(THIRD), status: { type: 'active', activeFlags: [] } };
  const summaries = [summary, ...turns(THIRD)];
  let detail = [latest];
  const { socketPath, connections } = await mockDaemon(t, ({ id, method, params }, socket) => {
    if (method === 'thread/read') socket.send(JSON.stringify({ id, result: { thread: metadata } }));
    else if (method === 'thread/turns/list') {
      const data = params.itemsView === 'summary' ? summaries : detail;
      socket.send(JSON.stringify(data ? { id, result: { data } } : { id, error: { code: -32602 } }));
    } else return;
    return true;
  });
  const client = new CodexClient({ socketPath });
  assert.deepEqual(await client.readConversation(THIRD), { thread: metadata, turns: summaries, latest });
  assert.deepEqual(connections[0].messages.slice(-2).map((m) => m.params), [
    { threadId: THIRD, sortDirection: 'desc', itemsView: 'summary', limit: 8 },
    { threadId: THIRD, sortDirection: 'desc', itemsView: 'full', limit: 1 },
  ]);
  const limited = new CodexClient({ socketPath, maxPayloadBytes: 1024 });
  for (detail of [null, [{ ...latest, items: [{ type: 'commandExecution', aggregatedOutput: 'x'.repeat(2048) }] }]]) {
    assert.deepEqual(await limited.readConversation(THIRD), { thread: metadata, turns: summaries });
  }
  for (detail of [[], [summary], [latest, latest], [{ ...latest, id: 'other' }],
    [{ ...latest, status: 'completed' }], [{ ...latest, items: null }]]) {
    await assert.rejects(client.readConversation(THIRD), { code: 'codex_protocol' });
  }
});

const activeThread = { ...thread(THIRD), status: { type: 'active', activeFlags: [] } };
const question = { type: 'userMessage', id: 'question', content: [{ type: 'text', text: '任务' }] };
const progress = { type: 'agentMessage', id: 'progress', phase: 'commentary', text: '检查' };
const liveItem = (method, params) => ({ method, params: { threadId: THIRD, turnId: 'now', ...params } });

function liveDaemon(t, intercept) {
  return mockDaemon(t, (message, socket) => {
    const { id, method, params } = message;
    const send = (frame) => socket.send(JSON.stringify(frame));
    if (intercept?.(message, send)) return true;
    if (method === 'thread/read' || method === 'thread/resume') send({ id, result: { thread: activeThread } });
    else if (method === 'thread/turns/list') {
      const turn = { id: 'now', status: 'inProgress', itemsView: params.itemsView, items: [question] };
      send({ id, result: { data: [turn] } });
    } else return false;
    return true;
  });
}

test('joining an active thread buffers early events and only updates the selected turn until completion', async (t) => {
  let notify;
  const { socketPath, connections } = await liveDaemon(t, ({ method }, send) => {
    if (method === 'thread/resume') {
      notify = send;
      send(liveItem('item/started', { item: progress }));
      send(liveItem('item/agentMessage/delta', { itemId: progress.id, delta: '中' }));
    }
  });
  const frames = [];
  const controller = new AbortController();
  await new CodexClient({ socketPath }).followConversation(THIRD.slice(0, 29), {
    cwd: CWD, signal: controller.signal,
    onChange(read) {
      frames.push(read());
      if (frames.length !== 1) return;
      notify(liveItem('item/completed', { threadId: FIRST, item: { ...progress, text: 'private' } }));
      notify(liveItem('item/completed', { turnId: 'old', item: { ...progress, text: 'private' } }));
      notify(liveItem('item/completed', { item: { ...progress, text: '检查完成' } }));
      notify(liveItem('turn/completed', { turn: { id: 'now' } }));
      notify(liveItem('item/started', { item: { ...progress, id: 'late', text: 'private' } }));
    },
  });
  assert.deepEqual(frames.map((frame) => frame.messages.at(-1)), [
    { role: 'assistant', kind: 'progress', text: '检查中', streaming: true },
    { role: 'assistant', kind: 'progress', text: '检查完成' },
  ]);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const { messages } = connections[0];
  assert.deepEqual(messages.map((m) => m.method), [
    'initialize', 'initialized', 'thread/loaded/list', 'thread/read', 'thread/resume', 'thread/turns/list', 'thread/turns/list',
  ]);
  assert.deepEqual(messages[4].params, { threadId: THIRD, excludeTurns: true });
});

test('a live reader neither joins idle, mismatched or blocked threads nor answers server requests', async (t) => {
  let before;
  let after;
  let prompt;
  const { socketPath, connections } = await liveDaemon(t, ({ method, id }, send) => {
    if (method === 'thread/read') send({ id, result: { thread: before } });
    else if (method === 'thread/resume') {
      if (prompt) send({ id, ...liveItem('item/commandExecution/requestApproval', {}) });
      send({ id, result: { thread: after } });
    } else return;
    return true;
  });
  const client = new CodexClient({ socketPath });
  const frames = [];
  const follow = () => client.followConversation(THIRD, { cwd: CWD, onChange: (read) => frames.push(read()) });
  for (before of [thread(THIRD), { ...activeThread, cwd: '/elsewhere' },
    { ...activeThread, status: { type: 'active', activeFlags: ['waitingOnApproval'] } }]) {
    if (before.status.type === 'idle') await follow();
    else await assert.rejects(follow(), { code: 'codex_protocol' });
    assert.equal(connections.at(-1).messages.at(-1).method, 'thread/read');
  }
  before = activeThread;
  after = { ...activeThread, id: FIRST };
  await assert.rejects(follow(), { code: 'codex_protocol' });
  after = activeThread;
  prompt = true;
  await follow();
  assert.equal(connections.at(-1).messages.at(-1).method, 'thread/resume');
  assert.deepEqual(frames, []);
});

test('an oversized detail frame only retries once with a fresh identity check and live summary', async (t) => {
  const { socketPath, connections } = await liveDaemon(t, ({ method, id, params }, send) => {
    if (method === 'thread/resume') send(liveItem('item/started', { item: progress }));
    if (params?.itemsView !== 'full') return;
    send({ id, result: { private: 'x'.repeat(2048) } });
    return true;
  });
  const controller = new AbortController();
  let frame;
  const result = new CodexClient({ socketPath, maxPayloadBytes: 1024 }).followConversation(THIRD, {
    signal: controller.signal, cwd: CWD, onChange(read) { frame = read(); controller.abort(); },
  });
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(connections.length, 2);
  assert.equal(connections[1].messages.at(-1).params.itemsView, 'summary');
  assert.equal(connections[1].messages[2].method, 'thread/loaded/list');
  assert.deepEqual(frame.messages.map((m) => m.text), ['任务', '检查']);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('a silent upstream is rechecked for completion even if the last event was lost', { timeout: 8000 }, async (t) => {
  let active = true;
  const { socketPath, connections } = await liveDaemon(t, ({ id, method }, send) => {
    if (method !== 'thread/read' || active) return;
    send({ id, result: { thread: thread(THIRD) } });
    return true;
  });
  await new CodexClient({ socketPath }).followConversation(THIRD, { cwd: CWD, onChange() { active = false; } });
  assert.equal(connections.length, 1);
  assert.deepEqual(connections[0].messages.slice(-2).map((m) => m.method), ['thread/loaded/list', 'thread/read']);
});
