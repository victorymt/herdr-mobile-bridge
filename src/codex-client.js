import net from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import WebSocket from 'ws';
import { matchesThread, THREAD_ID, TITLE_PREFIX, TURN_LIMIT } from './codex-conversation.js';

const LOADED_LIMIT = 512;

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

// Each read gets a private connection to the already-running local daemon.
// Do not start, resume, subscribe to or send input to a thread here.
export class CodexClient {
  constructor({ socketPath = defaultSocketPath(), timeoutMs = 2000, maxPayloadBytes = 2 * 1024 * 1024 } = {}) {
    this.socketPath = socketPath;
    this.timeoutMs = timeoutMs;
    this.maxPayloadBytes = maxPayloadBytes;
  }

  async readConversation(idOrPrefix, { signal, cwd } = {}) {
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
      let expectedId = 1;
      let threadId;
      let thread;
      let summaries;
      const abort = () => finish(cancelled());
      const timer = setTimeout(() => finish(failure('codex_timeout')), timeoutMs);
      function finish(error, turns, latest) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) {
          socket.terminate();
          reject(error);
        } else {
          socket.close();
          resolve(latest ? { thread, turns, latest } : { thread, turns });
        }
      }
      function send(message) {
        socket.send(JSON.stringify(message), (error) => {
          if (error) finish(failure());
        });
      }

      signal?.addEventListener('abort', abort, { once: true });
      socket.on('error', (error) => {
        // The detail page includes tool output. Keep the validated summary
        // when a large log exceeds the per-frame limit.
        if (summaries && error.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') finish(null, summaries);
        else finish(failure());
      });
      socket.once('close', () => finish(failure()));
      socket.once('open', () => {
        if (settled) return;
        send({
          id: expectedId,
          method: 'initialize',
          params: {
            clientInfo: { name: 'herdr_mobile_bridge', title: 'Herdr Mobile Bridge', version: '0.1.0' },
            capabilities: { experimentalApi: false, requestAttestation: false },
          },
        });
      });
      socket.on('message', (data, binary) => {
        if (settled) return;
        if (binary) return finish(failure('codex_protocol'));
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return finish(failure('codex_protocol'));
        }
        // A server request can reuse our ID. It is never a response to our read.
        if (typeof message?.method === 'string') return;
        if (summaries && message?.id === expectedId && [-32601, -32602].includes(message.error?.code)) {
          return finish(null, summaries);
        }
        if (message?.id !== expectedId || message.error || !message.result
            || typeof message.result !== 'object' || Array.isArray(message.result)) {
          return finish(failure('codex_protocol'));
        }
        if (expectedId === 1) {
          send({ method: 'initialized' });
          send({ id: ++expectedId, method: 'thread/loaded/list', params: { limit: LOADED_LIMIT } });
        } else if (expectedId === 2) {
          threadId = loadedThreadId(message.result, idOrPrefix);
          if (!threadId) return finish(failure('codex_protocol'));
          send({ id: ++expectedId, method: 'thread/read', params: { threadId, includeTurns: false } });
        } else if (expectedId === 3) {
          thread = message.result.thread;
          if (!matchesThread(thread, threadId, cwd)) return finish(failure('codex_protocol'));
          send({
            id: ++expectedId,
            method: 'thread/turns/list',
            params: { threadId, limit: TURN_LIMIT, sortDirection: 'desc', itemsView: 'summary' },
          });
        } else if (expectedId === 4) {
          const turns = message.result.data;
          if (!Array.isArray(turns) || turns.length > TURN_LIMIT || turns.some((turn) => !Array.isArray(turn?.items))) {
            return finish(failure('codex_protocol'));
          }
          // Keep older turns compact. The newest turn retains its progress
          // even after completion so fast operations don't vanish between reads.
          const latest = turns[0];
          if (latest?.itemsView !== 'summary' || typeof latest.id !== 'string' || !latest.id
              || latest.status !== (thread.status.type === 'active' ? 'inProgress' : 'completed')) {
            return finish(null, turns);
          }
          summaries = turns;
          send({
            id: ++expectedId,
            method: 'thread/turns/list',
            params: { threadId, limit: 1, sortDirection: 'desc', itemsView: 'full' },
          });
        } else {
          const page = message.result.data;
          if (!Array.isArray(page) || page.length !== 1 || !Array.isArray(page[0]?.items)
              || page[0].id !== summaries[0].id || page[0].status !== summaries[0].status
              || page[0].itemsView !== 'full') return finish(failure('codex_protocol'));
          finish(null, summaries, page[0]);
        }
      });
    });
  }
}
