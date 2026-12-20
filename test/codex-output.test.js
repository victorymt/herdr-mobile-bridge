import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BridgeServer } from '../src/server.js';

const threadId = '01a287d4-f825-7442-97ba-ba18d75e8b5f';
const prefix = threadId.slice(0, 29);
const output = '/api/panes/w1%3Ap1/output';
const auto = `${output}?view=auto`;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'herdr-codex-output-'));
  const pane = {
    pane_id: 'w1:p1', terminal_id: 'private-terminal', agent: 'codex', agent_status: 'working',
    foreground_cwd: '/tmp/project', terminal_title_stripped: `任务 | project | ${prefix}...`,
  };
  const native = {
    thread: {
      id: threadId, cwd: pane.foreground_cwd, ephemeral: false, parentThreadId: null,
      attachedToThreadId: null, source: 'vscode', threadSource: 'user', canAcceptDirectInput: true,
      status: { type: 'active', activeFlags: [] },
    },
    turns: [
      { status: 'inProgress', itemsView: 'summary', items: [
        { type: 'userMessage', content: [{ type: 'text', text: '继续', text_elements: [] }] },
      ] },
      { status: 'completed', itemsView: 'summary', items: [
        { type: 'userMessage', content: [{ type: 'text', text: '检查一下', text_elements: [] }] },
        { type: 'commandExecution', command: 'private-command', aggregatedOutput: 'private-output' },
        { type: 'reasoning', summary: ['private-summary'] },
        { type: 'agentMessage', id: 'private-item', text: '已检查。\n一切正常。', phase: 'final_answer' },
      ] },
    ],
  };
  const reads = [];
  const terminals = [];
  const controls = [];
  const herdrClient = {
    async snapshot() { return { panes: [{ ...pane }] }; },
    async readPane(...args) {
      terminals.push(args);
      return { text: '模拟终端', revision: 12 };
    },
    async promptAgent(...args) { controls.push(['prompt', ...args]); },
    async sendPaneInput(...args) { controls.push(['input', ...args]); },
  };
  const codexClient = {
    async readConversation(...args) {
      reads.push(args);
      return native;
    },
  };
  const server = new BridgeServer({
    config: {
      host: '127.0.0.1', port: 0, stateDir: root, socketPath: join(root, 'herdr.sock'),
      token: 'owner-token', secret: 'hook-secret',
    },
    herdrClient,
    codexClient,
  });
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  await server.start();
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { key, body, auth = true, status = 200 } = {}) {
    const headers = {};
    if (auth) headers.authorization = 'Bearer owner-token';
    if (key) headers['X-Conversation-Key'] = key;
    if (body) headers['content-type'] = 'application/json';
    const response = await fetch(`${base}${path}`, {
      method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(JSON.stringify(data), /01a287d4|\/tmp\/project|private-|owner-token|hook-secret/);
    return data;
  }
  async function getKey() {
    const state = await request('/api/state');
    const key = state.panes[0].conversation_key;
    assert.ok(typeof key === 'string' && key.length > 0);
    assert.equal(state.snapshot.panes[0].conversation_key, key);
    assert.equal(state.panes[0].terminal_title_stripped, '任务 | project');
    return key;
  }
  return { request, getKey, pane, native, codexClient, herdrClient, reads, terminals, controls, store: server.store };
}

function assertTerminal(data) {
  assert.equal(data.output, '模拟终端');
  assert.equal(data.revision, 12);
  assert.equal(data.conversation, undefined);
}

function assertChanged(data) {
  assert.equal(data.error.code, 'conversation_changed');
  assert.equal(data.conversation, undefined);
  assert.equal(data.output, undefined);
  assert.equal(data.text, undefined);
}

test('authenticated auto output returns chronological Codex messages without terminal or RPC metadata', async (t) => {
  const { request, getKey, reads, terminals } = await fixture(t);
  const key = await getKey();
  await request(auto, { key, auth: false, status: 401 });
  assert.equal(reads.length, 0);
  const diagnostics = await request('/api/diagnostics');
  assert.doesNotMatch(JSON.stringify(diagnostics), /conversation_key/);
  assert.ok(!JSON.stringify(diagnostics).includes(key));
  const data = await request(auto, { key });
  assert.deepEqual(data, {
    ok: true, pane_id: 'w1:p1',
    conversation: {
      status: 'active',
      messages: [
        { role: 'user', text: '检查一下' },
        { role: 'assistant', text: '已检查。\n一切正常。' },
        { role: 'user', text: '继续' },
      ],
    },
  });
  assert.equal(reads.length, 1);
  assert.equal(reads[0][0], prefix);
  assert.equal(reads[0][1].cwd, '/tmp/project');
  assert.equal(terminals.length, 0);
});

test('renaming a Codex thread keeps its key and an unnamed thread exposes neither title ID', async (t) => {
  const { request, pane, reads } = await fixture(t);
  pane.terminal_title_stripped = `${threadId} | project | ${threadId}`;
  pane.terminal_title = `⠋ ${pane.terminal_title_stripped}`;
  const state = await request('/api/state');
  const { conversation_key: key, terminal_title_stripped: title } = state.panes[0];
  assert.equal(title, 'project');
  assert.ok(key);
  pane.terminal_title_stripped = `新名字 | project | ${threadId}`;
  pane.terminal_title = `⠼ ${pane.terminal_title_stripped}`;
  const data = await request(auto, { key });
  assert.equal(data.conversation.status, 'active');
  assert.equal(reads[0][0], threadId);
});

test('legacy output and auto output without a key keep the original Herdr read options', async (t) => {
  const { request, getKey, reads, terminals } = await fixture(t);
  const key = await getKey();
  assertTerminal(await request(`${output}?lines=45&format=ansi`, { key }));
  assertTerminal(await request(auto));
  assert.deepEqual(terminals[0], ['w1:p1', 45, { source: 'recent', format: 'ansi', stripAnsi: false }]);
  assert.equal(reads.length, 0);
});

test('a project name and directory alone cannot identify a Codex thread', async (t) => {
  const { request, pane, reads } = await fixture(t);
  pane.terminal_title_stripped = '任务 | project';
  const state = await request('/api/state');
  assert.equal(state.panes[0].conversation_key, null);
  assertTerminal(await request(auto));
  assert.equal(reads.length, 0);
});

test('even a complete thread ID in a title cannot bind a pane without a terminal ID', async (t) => {
  const { request, pane, reads } = await fixture(t);
  pane.terminal_title_stripped = `任务 | project | ${threadId}`;
  delete pane.terminal_id;
  const state = await request('/api/state');
  assert.equal(state.panes[0].conversation_key, null);
  assertTerminal(await request(auto));
  assert.equal(reads.length, 0);
});

test('approval prompts, blocked panes and unavailable Codex reads preserve the actionable terminal', async (t) => {
  const { request, getKey, pane, native, codexClient, reads } = await fixture(t);
  const key = await getKey();
  native.thread.status.activeFlags = ['waitingOnApproval'];
  assertTerminal(await request(auto, { key }));
  assert.equal(reads.length, 1);
  native.thread.status.activeFlags = [];
  pane.agent_status = 'blocked';
  assertTerminal(await request(auto, { key }));
  assert.equal(reads.length, 1);
  pane.agent_status = 'working';
  codexClient.readConversation = async () => {
    pane.agent_status = 'blocked';
    return native;
  };
  assertTerminal(await request(auto, { key }));
  pane.agent_status = 'working';
  codexClient.readConversation = async () => { throw new Error('private-rpc-error'); };
  assertTerminal(await request(auto, { key }));
});

test('a failed turn leaves the error visible in the terminal without forwarding native error details', async (t) => {
  const { request, getKey, native, pane } = await fixture(t);
  pane.agent_status = 'idle';
  native.thread.status = { type: 'idle' };
  native.turns[0].status = 'failed';
  native.turns[0].error = { message: 'private-turn-error' };
  assertTerminal(await request(auto, { key: await getKey() }));
});

test('a replacement terminal invalidates cached keys for reads and both control routes', async (t) => {
  const { request, getKey, pane, reads, terminals, controls } = await fixture(t);
  const key = await getKey();
  pane.terminal_id = 'private-replacement';
  assertChanged(await request(auto, { key, status: 409 }));
  for (const method of ['prompt', 'input']) {
    const cachedKey = await getKey();
    assert.notEqual(cachedKey, key);
    pane.terminal_id = `private-replacement-${method}`;
    const body = { pane_id: pane.pane_id, conversation_key: cachedKey, text: '继续' };
    assertChanged(await request(`/api/control/${method}`, { body, status: 409 }));
  }
  assert.deepEqual([reads, terminals, controls], [[], [], []]);
});

test('a stored Codex label alone never changes the control contract of a non-agent pane', async (t) => {
  const { request, pane, store, controls } = await fixture(t);
  delete pane.agent;
  store.listPaneStatuses = async () => ({ [pane.pane_id]: { agent: 'codex' } });
  const { panes: [mobile] } = await request('/api/state');
  assert.equal(mobile.agent, 'codex');
  assert.equal(Object.hasOwn(mobile, 'conversation_key'), false);
  const body = { pane_id: mobile.pane_id, conversation_key: mobile.conversation_key, text: '继续' };
  await request('/api/control/input', { body, status: 202 });
  assertChanged(await request('/api/control/input', { body: { ...body, conversation_key: null }, status: 409 }));
  assert.equal(controls.length, 1);
});

test('a phone that saw an unmarked Codex pane cannot send into a newly identified conversation', async (t) => {
  const { request, pane, herdrClient, controls, reads } = await fixture(t);
  const marked = pane.terminal_title_stripped;
  const body = { pane_id: pane.pane_id, conversation_key: null, text: '仅限原任务' };
  for (const method of ['input', 'prompt']) {
    const path = `/api/control/${method}`;
    pane.terminal_title_stripped = '未识别的会话';
    await request(path, { body, status: 202 });
    assert.equal((await request('/api/state')).panes[0].conversation_key, null);
    pane.terminal_title_stripped = marked;
    assertChanged(await request(path, { body, status: 409 }));
    assert.ok((await request('/api/state')).panes[0].conversation_key);
  }
  pane.terminal_title_stripped = '未识别的会话';
  for (const panes of [[], [pane, pane], [{ ...pane, agent: 'claude' }]]) {
    herdrClient.snapshot = async () => ({ panes });
    assertChanged(await request('/api/control/input', { body, status: 409 }));
  }
  assert.deepEqual(controls.map(([method]) => method), ['input', 'prompt']);
  assert.equal(reads.length, 0);
});

for (const result of ['success', 'failure']) {
  test(`switching threads during a native read rejects stale results on ${result}`, async (t) => {
    const { request, getKey, pane, codexClient, native, terminals } = await fixture(t);
    const key = await getKey();
    codexClient.readConversation = async () => {
      pane.terminal_title_stripped = pane.terminal_title_stripped.replace('ba18d', 'ba18e');
      if (result === 'failure') throw new Error('private-rpc-error');
      return native;
    };
    assertChanged(await request(auto, { key, status: 409 }));
    assert.equal(terminals.length, 0);
  });
}

test('a pane replacement while reading the fallback terminal discards the terminal text', async (t) => {
  const { request, getKey, native, pane, herdrClient } = await fixture(t);
  const key = await getKey();
  native.thread.status.activeFlags = ['waitingOnApproval'];
  herdrClient.readPane = async () => {
    pane.terminal_id = 'private-replacement';
    return { text: 'private-other-terminal' };
  };
  assertChanged(await request(auto, { key, status: 409 }));
});

test('valid conversation controls and legacy unkeyed controls send only Herdr arguments', async (t) => {
  const { request, getKey, controls, pane } = await fixture(t);
  const key = await getKey();
  for (const conversation_key of [key, undefined]) {
    const body = { pane_id: pane.pane_id, conversation_key, text: '继续' };
    await request('/api/control/prompt', { body, status: 202 });
    await request('/api/control/input', { body: { ...body, keys: ['Enter'] }, status: 202 });
  }
  const expected = [
    ['prompt', 'w1:p1', '继续'],
    ['input', 'w1:p1', { text: '继续', keys: ['enter'] }],
  ];
  assert.deepEqual(controls, [...expected, ...expected]);
});

test('an active native read catches up on progress, keeping tool details local and the final answer distinct', async (t) => {
  const { request, getKey, native, terminals } = await fixture(t);
  const key = await getKey();
  const current = native.turns[0];
  current.id = 'private-turn';
  const tool = { type: 'commandExecution', id: 'private-tool', status: 'inProgress', command: 'private-command' };
  const latest = native.latest = { ...current, itemsView: 'full', items: [
    ...current.items,
    { type: 'agentMessage', text: '检查模块', phase: 'commentary' },
    { type: 'reasoning', content: ['private-reasoning'] },
    { type: 'hookPrompt', fragments: ['private-hook'] },
    tool,
  ] };
  const first = (await request(auto, { key })).conversation;
  assert.equal(first.status, 'active');
  assert.deepEqual(first.messages.slice(2), [
    { role: 'user', text: '继续' },
    { role: 'assistant', kind: 'progress', text: '检查模块' },
    { role: 'assistant', kind: 'tool', status: 'inProgress', text: '正在执行命令' },
  ]);
  tool.status = 'completed';
  tool.aggregatedOutput = 'private-stdout';
  latest.items.push({ type: 'agentMessage', phase: 'partial_answer', text: '检查通过' });
  assert.deepEqual((await request(auto, { key })).conversation.messages.slice(-2), [
    { role: 'assistant', kind: 'tool', status: 'completed', text: '执行命令完成' },
    { role: 'assistant', kind: 'progress', text: '检查通过' },
  ]);
  current.status = latest.status = 'completed';
  native.thread.status = { type: 'idle' };
  const reply = { type: 'agentMessage', phase: 'final_answer', text: '已完成' };
  current.items.push(reply);
  latest.items.push(reply);
  const done = (await request(auto, { key })).conversation;
  assert.equal(done.status, 'idle');
  assert.equal(done.messages.length, 7);
  assert.deepEqual(done.messages.at(-1), { role: 'assistant', text: '已完成' });
  assert.equal(terminals.length, 0);
});
