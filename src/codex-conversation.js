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

function visibleReply(item) {
  const { phase, moderation } = item;
  if (phase != null && phase !== 'final_answer') return false;
  if (moderation != null && (moderation.moderated !== false
      || (moderation.display != null && moderation.display.mode !== 'show'))) return false;
  return typeof item.text === 'string';
}

// Project only the text fields we display. Work backwards to budget for the
// newest messages first, then restore both turn order and item order.
export function mobileConversation({ thread, turns }, { marker, cwd }) {
  if (typeof thread?.id !== 'string' || !THREAD_ID.test(thread.id) || !thread.id.startsWith(marker)
      || !matchesThread(thread, thread.id, cwd)
      || !Array.isArray(turns) || !turns.length || turns.length > TURN_LIMIT) return null;
  const status = thread.status.type;
  if (turns[0]?.status !== (status === 'active' ? 'inProgress' : 'completed')) return null;

  const messages = [];
  let remaining = 64 * 1024;
  for (const turn of turns) {
    if (turn?.itemsView !== 'summary' || !Array.isArray(turn.items)) return null;
    for (let i = turn.items.length - 1; i >= 0 && remaining > 0 && messages.length < 32; i--) {
      const item = turn.items[i];
      const user = item?.type === 'userMessage';
      if (!user && item?.type !== 'agentMessage') continue;
      if (!user && !visibleReply(item)) {
        if (turn === turns[0] && item.moderation != null) return null;
        continue;
      }
      if (turn === turns[0] && status === 'active' && item.questions?.length) return null;
      const text = user ? userText(item.content) : item.text;
      if (!text.trim()) continue;
      const message = { role: user ? 'user' : 'assistant', text };
      if (text.length > Math.min(remaining, 16 * 1024)) {
        message.text = text.slice(0, Math.min(remaining, 16 * 1024)).replace(/[\ud800-\udbff]$/, '');
        message.truncated = true;
      }
      remaining -= message.text.length;
      if (message.text) messages.push(message);
    }
    // Don't present an earlier answer as the current result.
    if (!messages.length || (status === 'idle' && messages[0].role !== 'assistant')) return null;
  }
  return { status, messages: messages.reverse() };
}
