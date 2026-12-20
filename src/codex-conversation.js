import { createHmac } from 'node:crypto';
import { isAbsolute } from 'node:path';

export const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const TITLE_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{5}$/;
export const TURN_LIMIT = 8;

// Codex currently renders thread-id as the first 29 characters plus "...".
// Never use the thread name, project name or a partial, free-form UUID match.
function titleId(tail) {
  if (THREAD_ID.test(tail)) return tail;
  const prefix = tail.slice(0, -3);
  return tail.endsWith('...') && TITLE_PREFIX.test(prefix) ? prefix : null;
}

function firstComponent(title) {
  return title.split(' | ', 1)[0].replace(/^[\u2800-\u28ff] /u, '');
}

function titleMarker(title) {
  if (typeof title !== 'string' || /[\u0000-\u001f\u007f]/.test(title)) return null;
  const separator = title.lastIndexOf(' | ');
  if (separator <= 0) return null;
  const marker = titleId(title.slice(separator + 3));
  const first = firstComponent(title);
  if (!marker || (THREAD_ID.test(first) && !first.startsWith(marker))) return null;
  return marker;
}

// An unnamed thread can ALSO put its full UUID in the first title component.
// Scrub before applying the display length limit, including on historical events.
export function mobileTitle(value) {
  if (typeof value !== 'string') return value;
  const title = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const parts = title.split(' | ');
  if (titleId(parts.at(-1).replace(/…$/, '...'))) parts.pop();
  if (THREAD_ID.test(firstComponent(title))) parts.shift();
  return parts.join(' | ');
}

// Only raw, live pane data can provide a binding. The opaque key survives
// renames and spinner changes, but not terminal reuse or a bridge restart.
export function codexBinding(pane, secret, socketPath) {
  if (pane?.agent !== 'codex' || !pane.pane_id
      || typeof pane.terminal_id !== 'string' || !pane.terminal_id.trim()
      || typeof pane.foreground_cwd !== 'string' || !isAbsolute(pane.foreground_cwd)) return null;
  const marker = titleMarker(pane.terminal_title_stripped ?? pane.terminal_title);
  if (!marker || (pane.terminal_title != null && titleMarker(pane.terminal_title) !== marker)) return null;
  const cwd = pane.foreground_cwd;
  const key = createHmac('sha256', secret)
    .update(JSON.stringify([socketPath, pane.pane_id, pane.terminal_id, cwd, marker]))
    .digest('base64url');
  return { key, marker, cwd, blocked: pane.agent_status === 'blocked' || pane.final_status === 'blocked' };
}

export function matchesThread(thread, id, cwd) {
  if (thread?.id !== id || thread.ephemeral !== false || thread.parentThreadId != null
      || thread.attachedToThreadId != null || thread.canAcceptDirectInput === false) return false;
  if (cwd !== undefined && thread.cwd !== cwd) return false;
  const { type, activeFlags } = thread.status ?? {};
  if (type !== 'active' && type !== 'idle') return false;
  if ((type === 'active' || activeFlags != null) && (!Array.isArray(activeFlags) || activeFlags.length)) return false;
  return ['cli', 'vscode'].includes(thread.source)
    && (thread.threadSource == null || thread.threadSource === 'user');
}

function userText(content) {
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') parts.push(part.text);
    else if (['image', 'localImage'].includes(part?.type)) parts.push('[图片]');
    else if (['audio', 'localAudio'].includes(part?.type)) parts.push('[音频]');
  }
  return parts.join('\n');
}

const TOOL_LABELS = new Map([
  ['commandExecution', '执行命令'],
  ['fileChange', '修改文件'],
  ['mcpToolCall', '调用 MCP 工具'],
  ['dynamicToolCall', '调用工具'],
  ['collabAgentToolCall', '协调子任务'],
]);

// Never include command lines, file paths, tool parameters, outputs or reasoning.
function toolMessage(item) {
  const label = TOOL_LABELS.get(item.type);
  if (!label) return null;
  const { status } = item;
  let text;
  switch (status) {
    case 'inProgress': text = `正在${label}`; break;
    case 'completed': text = `${label}完成`; break;
    case 'failed': text = `${label}失败`; break;
    case 'interrupted': text = `${label}已中断`; break;
    case 'declined': text = `已拒绝${label}`; break;
    default: return null;
  }
  return { role: 'assistant', kind: 'tool', status, text };
}

function hiddenReply({ moderation }) {
  return moderation != null && (moderation.moderated !== false
    || (moderation.display != null && moderation.display.mode !== 'show'));
}

function projectItem(item, detailed) {
  if (item?.type === 'userMessage') return { role: 'user', text: userText(item.content) };
  if (item?.type !== 'agentMessage') return detailed && item ? toolMessage(item) : null;
  if (typeof item.text !== 'string' || hiddenReply(item)) return null;
  if (item.phase == null || item.phase === 'final_answer') return { role: 'assistant', text: item.text };
  if (detailed && ['commentary', 'partial_answer'].includes(item.phase)) {
    return { role: 'assistant', kind: 'progress', text: item.text };
  }
  return null;
}

// Project only the text fields we display. Work backwards to budget for the
// newest messages first, then restore both turn order and item order.
export function mobileConversation({ thread, turns, latest }, { marker, cwd }, streaming) {
  if (typeof thread?.id !== 'string' || !THREAD_ID.test(thread.id) || !thread.id.startsWith(marker)
      || !matchesThread(thread, thread.id, cwd)
      || !Array.isArray(turns) || turns.length > TURN_LIMIT) return null;
  const status = thread.status.type;
  if (!turns.length) {
    return status === 'idle' && thread.preview === '' && !latest ? { status, messages: [] } : null;
  }
  if (turns[0]?.status !== (status === 'active' ? 'inProgress' : 'completed')) return null;
  if (latest && (typeof latest.id !== 'string' || !latest.id || latest.id !== turns[0].id
      || latest.status !== turns[0].status || latest.itemsView !== 'full' || !Array.isArray(latest.items))) return null;

  const unavailable = (item) => item?.type === 'agentMessage'
    && (hiddenReply(item) || (status === 'active' && item.questions?.length));
  if (latest?.items.some(unavailable)) return null;
  const messages = [];
  let toolBudget = 8;
  let remaining = 64 * 1024;
  for (const turn of turns) {
    if (turn?.itemsView !== 'summary' || !Array.isArray(turn.items)) return null;
    const newest = turn === turns[0];
    const detailed = newest && Boolean(latest);
    const items = detailed ? latest.items : turn.items;
    if (newest && turn.items.some(unavailable)) return null;
    for (let i = items.length - 1; i >= 0 && remaining > 0 && messages.length < 32; i--) {
      const message = projectItem(items[i], detailed);
      if (!message?.text.trim()) continue;
      if (detailed && streaming?.has(items[i])) message.streaming = true;
      // Repeated tool updates must not crowd out the question and progress.
      if (message.kind === 'tool') {
        if (!toolBudget) continue;
        toolBudget--;
      }
      if (message.text.length > Math.min(remaining, 16 * 1024)) {
        message.text = message.text.slice(0, Math.min(remaining, 16 * 1024)).replace(/[\ud800-\udbff]$/, '');
        message.truncated = true;
      }
      remaining -= message.text.length;
      if (message.text) messages.push(message);
    }
    // An idle turn needs an actual answer, even if it has progress messages.
    if (!messages.length) return null;
    if (newest && status === 'idle') {
      const answer = messages.find((message) => message.kind !== 'tool');
      if (answer?.role !== 'assistant' || answer.kind) return null;
    }
  }
  return { status, messages: messages.reverse() };
}

// A live view exists only for the lifetime of one authenticated reader. Keep
// persisted items in order and update their positions when a tool completes.
export function liveConversation(snapshot, binding) {
  const { thread, turns } = snapshot;
  if (thread?.status?.type !== 'active' || typeof turns?.[0]?.id !== 'string' || !turns[0].id
      || !mobileConversation(snapshot, binding)) return null;
  const base = snapshot.latest || turns[0];
  const latest = { id: base.id, status: 'inProgress', itemsView: 'full', items: [...base.items] };
  const positions = new Map(latest.items.map((item, index) => [item?.id, index]));
  const streaming = new Set();
  const read = () => mobileConversation({ thread, turns, latest }, binding, streaming);

  function update({ method, params }) {
    if (params?.threadId !== thread.id || params.turnId !== latest.id) return false;
    const start = method === 'item/started';
    const delta = method === 'item/agentMessage/delta';
    if (!start && !delta && method !== 'item/completed') return false;
    const item = params.item;
    const id = delta ? params.itemId : item?.id;
    if (typeof id !== 'string' || !id || id.length > 256) return false;
    const index = positions.get(id);
    const previous = latest.items[index];
    if (delta) {
      // A join replays item/started with the text generated so far. Never
      // present an orphaned suffix as a full answer or extend a settled item.
      if (!streaming.has(previous) || typeof params.delta !== 'string' || !params.delta
          || previous.text.length > 16384) return false;
      previous.text = (previous.text + params.delta).slice(0, 16385);
      return true;
    }
    if (item.type === 'agentMessage' && (hiddenReply(item) || item.questions?.length)) return null;
    if (previous) {
      // A persisted reply may already include the buffered start/deltas and
      // completion. Never regress a completed entry to an older state.
      if (start || previous.type !== item.type) return false;
      if (!streaming.has(previous) && previous.status !== 'inProgress') return false;
    }
    const projected = projectItem(item, true);
    if (!projected) return previous ? null : false;
    // Retain only display fields, never the command, arguments or output.
    const entry = { id, type: item.type };
    if (item.type === 'agentMessage') {
      entry.phase = item.phase;
      entry.text = projected.text.slice(0, 16385);
      if (start) streaming.add(entry);
    } else if (item.type === 'userMessage') {
      entry.content = [{ type: 'text', text: projected.text.slice(0, 16385) }];
    } else entry.status = item.status;
    if (previous) {
      streaming.delete(previous);
      latest.items[index] = entry;
    } else {
      // Reopen from a fresh page rather than growing the live tail forever.
      if (latest.items.length >= base.items.length + 128) return null;
      positions.set(id, latest.items.length);
      latest.items.push(entry);
    }
    return true;
  }
  return { update, read };
}
