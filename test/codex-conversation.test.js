import assert from 'node:assert/strict';
import test from 'node:test';
import { codexBinding, liveConversation, mobileConversation, mobileTitle } from '../src/codex-conversation.js';
import { canonicalContext } from '../src/event-bus.js';

const id = '01a287d4-f825-7442-97ba-ba18d75e8b5f';
const marker = id.slice(0, 29);
const cwd = '/tmp/工作区';
const title = `任务 | 含竖线 | 项目 | ${marker}...`;
const pane = { agent: 'codex', pane_id: 'w1:p1', terminal_id: 'term_1', terminal_title_stripped: title, foreground_cwd: cwd };
const thread = { id, source: 'vscode', cwd, ephemeral: false, status: { type: 'idle' } };
const reply = { type: 'agentMessage', phase: 'final_answer', text: '好的' };
const user = { type: 'userMessage', content: [{ type: 'text', text: '开始' }] };
const turn = { status: 'completed', itemsView: 'summary', items: [user, reply] };
const display = (turns, meta = thread) => mobileConversation({ thread: meta, turns }, { marker, cwd });

test('only a live Codex pane with a consistent terminal title can produce a scoped key', () => {
  const bind = (changes, secret = 'secret', path = '/tmp/socket') => codexBinding({ ...pane, ...changes }, secret, path);
  const { key } = bind();
  assert.ok(key);
  assert.equal(bind({ terminal_title: `⠸ ${title}` }).key, key);
  for (const change of [
    { terminal_id: 'term_2' }, { pane_id: 'w2:p2' }, { foreground_cwd: '/another' },
    { terminal_title_stripped: title.replace('ba18d', 'ba18e') },
  ]) assert.notEqual(bind(change).key, key);
  assert.notEqual(bind({}, 'other').key, key);
  assert.notEqual(bind({}, 'secret', '/other').key, key);
  for (const change of [
    { agent: 'claude' }, { agent: undefined, display_agent: 'codex' }, { terminal_id: ' ' },
    { terminal_title: title.replace('ba18d', 'ba18e') },
    { terminal_title_stripped: title.replace('任务', id.replace('ba18d', 'ba18e')) },
    { terminal_title_stripped: undefined, title }, { foreground_cwd: undefined, cwd },
    { foreground_cwd: 'relative' }, { terminal_title_stripped: `${title} | other` },
    { terminal_title_stripped: `${title}\n` }, { terminal_title_stripped: title.slice(0, -1) },
  ]) assert.equal(bind(change), null);
});

test('title redaction precedes truncation and covers both unnamed IDs and event metadata', () => {
  assert.equal(mobileTitle(title), '任务 | 含竖线 | 项目');
  assert.equal(mobileTitle('我的标题 | 123...'), '我的标题 | 123...');
  for (const suffix of [`${marker}...`, `${marker}…`, id]) {
    for (const end of ['', '\x07', '  ', '\r\n']) {
      const title = `⠴ ${id} | 项目 | ${suffix}${end}`;
      assert.equal(mobileTitle(title), '项目');
      assert.equal(canonicalContext({ context: { title } }, 'pane_updated').title, '项目');
      if (end || suffix.includes('…')) {
        assert.equal(codexBinding({ ...pane, terminal_title_stripped: title }, 'secret'), null);
      }
    }
  }
});

test('older summaries keep user and final text without attachments, tool calls or intermediate answers', () => {
  const items = [
    { ...user, content: [
      { type: 'image', url: 'hidden' }, { type: 'localImage', path: 'hidden' },
      { type: 'audio', fileId: 'hidden' }, { type: 'localAudio', path: 'hidden' },
      { type: 'text', text: '原文\n———', text_elements: [{ path: 'hidden' }] },
      { type: 'skill', name: 'hidden' }, { type: 'mention', path: 'hidden' },
    ] },
    { type: 'hookPrompt', fragments: ['hidden'] }, { type: 'fileChange', text: 'hidden' },
    { ...reply, phase: 'commentary', text: 'hidden' },
    { ...reply, phase: 'partial_answer', text: 'hidden' },
    { ...reply, phase: null, memoryCitation: 'hidden', moderation: { moderated: false, display: { mode: 'show' } } },
  ];
  assert.deepEqual(display([{ ...turn, items }]), {
    status: 'idle', messages: [
      { role: 'user', text: '[图片]\n[图片]\n[音频]\n[音频]\n原文\n———' },
      { role: 'assistant', text: '好的' },
    ],
  });
});

test('never present a stale summary in place of an unavailable, hidden, or pending latest answer', () => {
  for (const latest of [
    { ...turn, itemsView: 'full' }, { ...turn, status: 'interrupted' }, { ...turn, status: 'inProgress' },
    { ...turn, items: [] }, { ...turn, items: [user] },
    ...[{ moderated: true }, { moderated: false, display: { mode: 'hide' } },
      { moderated: false, display: { mode: 'block' } }, { display: { mode: 'unknown' } }]
      .map((moderation) => ({ ...turn, items: [user, { ...reply, text: 'hidden', moderation }] })),
  ]) assert.equal(display([latest, turn]), null);
  const pending = { ...turn, status: 'inProgress', items: [user, { ...reply, questions: [{ title: '选择' }] }] };
  assert.equal(display([pending, turn], { ...thread, status: { type: 'active', activeFlags: [] } }), null);
  assert.equal(display([]), null);
  assert.equal(display([turn], { ...thread, id: id.replace('ba18d', 'ba18e') }), null);
});

test('large summaries prioritize the newest messages and never split emoji at the text limit', () => {
  const text = `${'x'.repeat(16383)}🙂`;
  const huge = { ...turn, items: [user, { ...reply, text }] };
  const { messages } = display(Array(8).fill(huge));
  assert.equal(messages.at(-1).text, 'x'.repeat(16383));
  assert.equal(messages.at(-1).truncated, true);
  assert.ok(messages.reduce((n, message) => n + message.text.length, 0) <= 65536);
  const many = display([{ ...turn, items: Array.from({ length: 50 }, (_, i) => ({ ...reply, text: String(i) })) }]);
  assert.equal(many.messages.length, 32);
  assert.equal(many.messages.at(-1).text, '49');
});

test('only approved progress and recognized tool states enter the latest native turn', () => {
  const current = { ...turn, id: 'new', status: 'inProgress', items: [user] };
  const latest = { ...current, itemsView: 'full', items: [user] };
  const active = { ...thread, status: { type: 'active', activeFlags: [] } };
  const project = () => mobileConversation({ thread: active, turns: [current], latest }, { marker, cwd });
  latest.items.push(
    { type: 'fileChange', status: 'failed', changes: [{ path: 'private' }] },
    { type: 'mcpToolCall', status: 'declined', arguments: 'private' },
    { type: 'dynamicToolCall', status: 'completed', result: 'private' },
    { type: 'collabAgentToolCall', status: 'inProgress', prompt: 'private' },
    { type: 'commandExecution', status: 'unknown', text: 'private' },
    { type: 'functionCallOutput', status: 'completed', output: 'private' },
    { ...reply, phase: 'unknown', text: 'private' },
  );
  assert.deepEqual(project().messages.map((message) => message.text), [
    '开始', '修改文件失败', '已拒绝调用 MCP 工具', '调用工具完成', '正在协调子任务',
  ]);
  for (const extra of [{ questions: [{}] }, { moderation: { moderated: true } },
    { moderation: { moderated: false, display: { mode: 'hide' } } }]) {
    latest.items.push({ ...reply, phase: 'commentary', ...extra });
    assert.equal(project(), null);
    latest.items.pop();
    current.items.push({ ...reply, ...extra });
    assert.equal(project(), null);
    current.items.pop();
  }
  latest.id = 'wrong';
  assert.equal(project(), null);
  latest.id = current.id;
  active.status = { type: 'idle' };
  latest.status = current.status = 'completed';
  latest.items.push({ ...reply, phase: 'partial_answer' });
  assert.equal(project(), null);
});

test('frequent commands leave room for text and a trailing tool does not hide the final reply', () => {
  const summary = { ...turn, id: 'latest' };
  const completed = { type: 'commandExecution', status: 'completed' };
  const latest = { ...summary, itemsView: 'full', items: [user,
    { ...reply, phase: 'commentary', text: '检查中' }, ...Array(40).fill(completed), reply, completed] };
  const { messages } = mobileConversation({ thread, turns: [summary], latest }, { marker, cwd });
  assert.deepEqual(messages.filter((m) => m.kind !== 'tool').map((m) => m.text), ['开始', '检查中', '好的']);
  assert.equal(messages.filter((m) => m.kind === 'tool').length, 8);
});

function workingConversation(items = [user]) {
  const active = { ...thread, status: { type: 'active', activeFlags: [] } };
  const current = { ...turn, id: 'current', status: 'inProgress', items: [user] };
  const latest = { ...current, itemsView: 'full', items };
  const live = liveConversation({ thread: active, turns: [current], latest }, { marker, cwd });
  return {
    update: (method, params) => live.update({ method, params: { threadId: id, turnId: current.id, ...params } }),
    messages: () => live.read().messages,
  };
}

test('live progress reconciles a replayed prefix, concurrent tools, completions and late deltas', () => {
  const persisted = { ...reply, id: 'saved', text: '已保存' };
  const { update, messages } = workingConversation([user, persisted]);
  const item = { type: 'agentMessage', phase: 'commentary', id: 'one', text: '正在' };
  const tool = { type: 'collabAgentToolCall', id: 'tool', status: 'inProgress', prompt: 'private' };
  const change = { itemId: item.id, delta: '检查' };
  assert.equal(update('item/started', { item, threadId: 'other' }), false);
  assert.equal(update('item/started', { item, turnId: 'past' }), false);
  assert.equal(update('item/agentMessage/delta', change), false);
  assert.equal(update('item/started', { item: persisted }), false);
  assert.equal(update('item/started', { item }), true);
  assert.equal(update('item/started', { item: tool }), true);
  assert.equal(update('item/agentMessage/delta', change), true);
  assert.equal(update('item/agentMessage/delta', { ...change, turnId: 'past' }), false);
  assert.equal(update('item/agentMessage/delta', { ...change, threadId: 'other' }), false);
  assert.equal(update('item/started', { item }), false);
  assert.deepEqual(messages().slice(-2), [
    { role: 'assistant', kind: 'progress', text: '正在检查', streaming: true },
    { role: 'assistant', kind: 'tool', status: 'inProgress', text: '正在协调子任务' },
  ]);
  const done = { ...item, text: '检查结束' };
  assert.equal(update('item/completed', { item: done }), true);
  assert.equal(update('item/completed', { item: { ...tool, status: 'interrupted' } }), true);
  assert.equal(update('item/completed', { item: tool }), false);
  assert.equal(update('item/agentMessage/delta', change), false);
  assert.equal(update('item/completed', { item }), false);
  assert.deepEqual(messages().map((m) => m.text), ['开始', '已保存', '检查结束', '协调子任务已中断']);
  assert.ok(messages().every((m) => !m.streaming));
});

test('live projections drop private events, stop for hidden messages or input, and bound streaming text', () => {
  const { update, messages } = workingConversation();
  for (const item of [{ type: 'reasoning' }, { ...reply, phase: 'unknown' }, { type: 'hookPrompt' }]) {
    assert.equal(update('item/started', { item: { ...item, id: 'hidden', text: 'private' } }), false);
    assert.equal(update('item/agentMessage/delta', { itemId: 'hidden', delta: 'private' }), false);
  }
  const item = { ...reply, id: 'reply', text: 'x'.repeat(16383) };
  assert.equal(update('item/started', { item }), true);
  assert.equal(update('item/agentMessage/delta', { itemId: 'reply', delta: '🙂more' }), true);
  assert.equal(update('item/agentMessage/delta', { itemId: 'reply', delta: 'again' }), false);
  assert.deepEqual(messages(), [
    { role: 'user', text: '开始' },
    { role: 'assistant', text: item.text, streaming: true, truncated: true },
  ]);
  for (const extra of [{ questions: [{}] }, { moderation: { moderated: true } },
    { moderation: { moderated: false, display: { mode: 'hide' } } }, { phase: 'unknown' }]) {
    assert.equal(update('item/completed', { item: { ...item, ...extra } }), null);
  }
});
