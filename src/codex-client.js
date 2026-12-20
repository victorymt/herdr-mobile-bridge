import net from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import WebSocket from 'ws';
import { liveConversation, matchesThread, THREAD_ID, TITLE_PREFIX, TURN_LIMIT } from './codex-conversation.js';

const LOADED_LIMIT = 512;
const RECHECK_MS = 3000;

function defaultSocketPath() {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  return join(home, 'app-server-control', 'app-server-control.sock');
}

function failure(code = 'codex_unavailable') {
  // RPC failures, socket errors and abort reasons can all include private data.
  return Object.assign(new Error(code), { code });
}

function cancelled() {
  return new DOMException('Codex read cancelled', 'AbortError');
}

function loadedThreadId({ data, nextCursor }, idOrPrefix) {
  // A shortened title is only unambiguous if we checked every loaded ID.
  if (nextCursor !== null || !Array.isArray(data) || data.length > LOADED_LIMIT
      || data.some((id) => typeof id !== 'string' || !THREAD_ID.test(id))
      || new Set(data).size !== data.length) return null;
  const matches = data.filter((id) => id.startsWith(idOrPrefix));
  return matches.length === 1 ? matches[0] : null;
}

// Snapshot reads and live followers never share an RPC connection. A plain
// read must never subscribe to a thread, even when it is active.
export class CodexClient {
  constructor({ socketPath = defaultSocketPath(), timeoutMs = 2000, maxPayloadBytes = 2 * 1024 * 1024 } = {}) {
    this.socketPath = socketPath;
    this.timeoutMs = timeoutMs;
    this.maxPayloadBytes = maxPayloadBytes;
  }

  readConversation(idOrPrefix, options) {
    return this.#connect(idOrPrefix, options);
  }

  async followConversation(idOrPrefix, { signal, cwd, onChange } = {}) {
    if (!cwd || typeof onChange !== 'function') throw failure('codex_protocol');
    try {
      return await this.#connect(idOrPrefix, { signal, cwd }, onChange);
    } catch (error) {
      // ws closes a connection on an oversized frame. Recheck the target
      // on a fresh socket once, using summaries plus live events this time.
      if (error.code !== 'codex_detail_limit') throw error;
      return this.#connect(idOrPrefix, { signal, cwd }, onChange, false);
    }
  }

  async #connect(idOrPrefix, { signal, cwd } = {}, onChange, includeDetails = true) {
    if (signal?.aborted) throw cancelled();
    if (typeof idOrPrefix !== 'string' || !(THREAD_ID.test(idOrPrefix) || TITLE_PREFIX.test(idOrPrefix))) {
      throw failure('codex_protocol');
    }
    if (cwd !== undefined && (typeof cwd !== 'string' || !isAbsolute(cwd))) throw failure('codex_protocol');
    const { socketPath, timeoutMs, maxPayloadBytes } = this;
    if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || socketPath.includes('\0')
        || Buffer.byteLength(socketPath) > 107) throw failure();
    for (const limit of [timeoutMs, maxPayloadBytes]) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 0x7fffffff) throw failure();
    }

    return new Promise((resolve, reject) => {
      let socket;
      try {
        // Keep the actual path out of URL parsing (it may contain ':' or '#').
        socket = new WebSocket('ws+unix:///app-server-control.sock:/', {
          createConnection: () => net.connect({ path: socketPath }),
          followRedirects: false,
          perMessageDeflate: false,
          maxPayload: maxPayloadBytes,
          closeTimeout: 250,
        });
      } catch {
        reject(failure());
        return;
      }

      let settled = false;
      let expectedId = 0;
      let handleResult;
      let threadId;
      let thread;
      let summaries;
      let live;
      let joining = false;
      const pending = [];
      let pendingBytes = 0;
      const abort = () => finish(cancelled());
      const timedOut = () => finish(failure('codex_timeout'));
      let timer = setTimeout(timedOut, timeoutMs);
      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) {
          socket.terminate();
          reject(error);
        } else {
          socket.close();
          resolve(value);
        }
      }
      function send(message) {
        socket.send(JSON.stringify(message), (error) => {
          if (error) finish(failure());
        });
      }
      function request(method, params, receive) {
        handleResult = receive;
        send({ id: ++expectedId, method, params });
      }
      function invalid() {
        finish(failure('codex_protocol'));
      }
      // An HTTP heartbeat alone cannot detect a lost completion or a dead
      // upstream. Recheck identity and status even in the absence of events.
      function recheck() {
        timer = setTimeout(timedOut, timeoutMs);
        request('thread/loaded/list', { limit: LOADED_LIMIT }, (page) => {
          if (loadedThreadId(page, idOrPrefix) !== threadId) return finish();
          request('thread/read', { threadId, includeTurns: false }, (current) => {
            if (!matchesThread(current.thread, threadId, cwd) || current.thread.status.type !== 'active') return finish();
            clearTimeout(timer);
            timer = setTimeout(recheck, RECHECK_MS);
          });
        });
      }
      function snapshot(turns, latest) {
        const result = latest ? { thread, turns, latest } : { thread, turns };
        if (!onChange) return finish(null, result);
        live = liveConversation(result, { marker: idOrPrefix, cwd });
        if (!live) return invalid();
        // A new follower can get the current prefix and more deltas even
        // before resume returns. Reconcile them with the persisted page first.
        for (const event of pending) {
          if (live.update(event) === null) return finish();
        }
        pending.length = 0;
        summaries = null;
        clearTimeout(timer);
        timer = setTimeout(recheck, RECHECK_MS);
        onChange(live.read);
      }
      function readTurns() {
        request('thread/turns/list', {
          threadId, limit: TURN_LIMIT, sortDirection: 'desc', itemsView: 'summary',
        }, ({ data: turns }) => {
          if (!Array.isArray(turns) || turns.length > TURN_LIMIT || turns.some((turn) => !Array.isArray(turn?.items))) {
            return invalid();
          }
          const latest = turns[0];
          if (!includeDetails || latest?.itemsView !== 'summary' || typeof latest.id !== 'string' || !latest.id
              || latest.status !== (thread.status.type === 'active' ? 'inProgress' : 'completed')) {
            return snapshot(turns);
          }
          summaries = turns;
          request('thread/turns/list', {
            threadId, limit: 1, sortDirection: 'desc', itemsView: 'full',
          }, ({ data: page }) => {
            if (!Array.isArray(page) || page.length !== 1 || !Array.isArray(page[0]?.items)
                || page[0].id !== latest.id || page[0].status !== latest.status
                || page[0].itemsView !== 'full') return invalid();
            snapshot(turns, page[0]);
          });
        });
      }
      function readThread(result) {
        thread = result.thread;
        if (!matchesThread(thread, threadId, cwd)) return invalid();
        if (!onChange) return readTurns();
        if (thread.status.type !== 'active') return finish();
        // Codex publishes item events to joined clients only. No runtime
        // overrides, history, input or approval decisions go over this socket.
        joining = true;
        request('thread/resume', { threadId, excludeTurns: true }, (joined) => {
          if (!matchesThread(joined.thread, threadId, cwd) || joined.thread.status.type !== 'active') return invalid();
          readTurns();
        });
      }
      function notification(message, bytes) {
        const { method, params } = message;
        if (!onChange || !threadId || (params?.threadId && params.threadId !== threadId)) return;
        // Server requests can reuse the outstanding RPC id. Leave approval
        // and input to the original client and let the phone read its prompt.
        if (message.id != null) return finish();
        if (params?.threadId !== threadId) return;
        if (method === 'thread/status/changed') {
          if (params.status?.type !== 'active' || !matchesThread({ ...thread, status: params.status }, threadId, cwd)) {
            return finish();
          }
          return;
        }
        if (['turn/completed', 'turn/started', 'thread/closed', 'thread/archived'].includes(method)) return finish();
        if (!joining || !['item/started', 'item/agentMessage/delta', 'item/completed'].includes(method)) return;
        if (!live) {
          pendingBytes += bytes;
          if (pendingBytes > maxPayloadBytes || pending.length >= 512) return invalid();
          pending.push(message);
          return;
        }
        const changed = live.update(message);
        if (changed === null) return finish();
        if (changed) onChange(live.read);
      }

      signal?.addEventListener('abort', abort, { once: true });
      socket.on('error', (error) => {
        if (summaries && error.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') {
          if (onChange) finish(failure('codex_detail_limit'));
          else snapshot(summaries);
        } else finish(failure());
      });
      socket.once('close', () => finish(failure()));
      socket.once('open', () => {
        if (settled) return;
        request('initialize', {
          clientInfo: { name: 'herdr_mobile_bridge', title: 'Herdr Mobile Bridge', version: '0.1.0' },
          capabilities: { experimentalApi: false, requestAttestation: false },
        }, () => {
          send({ method: 'initialized' });
          request('thread/loaded/list', { limit: LOADED_LIMIT }, (page) => {
            threadId = loadedThreadId(page, idOrPrefix);
            if (!threadId) return invalid();
            request('thread/read', { threadId, includeTurns: false }, readThread);
          });
        });
      });
      socket.on('message', (data, binary) => {
        if (settled) return;
        if (binary) return invalid();
        try {
          const message = JSON.parse(data.toString());
          if (typeof message?.method === 'string') return notification(message, data.length);
          if (!handleResult || message?.id !== expectedId) return invalid();
          const receive = handleResult;
          handleResult = null;
          // Before the first user message Codex reports a specific RPC error
          // for the summary page. Never treat other invalid requests as empty.
          if (!onChange && !summaries && thread?.status.type === 'idle' && thread.preview === ''
              && message.error?.code === -32600 && message.error.message ===
                `thread ${threadId} is not materialized yet; thread/turns/list is unavailable before first user message`) {
            return snapshot([]);
          }
          if (summaries && [-32601, -32602].includes(message.error?.code)) return snapshot(summaries);
          if (message.error || !message.result || typeof message.result !== 'object'
              || Array.isArray(message.result)) return invalid();
          receive(message.result);
        } catch {
          invalid();
        }
      });
    });
  }
}
