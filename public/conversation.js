import { lexer, Tokenizer } from './marked.js?v=45';
import { colorCode } from './code-color.js?v=45';

function cellCount(line, tableContent) {
  // Mask escaped pipes and paired backslashes. Only discard outer cells
  // Marked considers blank (a full-width space is content).
  const cells = line.replace(/\\./g, 'x').split('|');
  if (!tableContent.test(cells[0])) cells.shift();
  if (cells.length && !tableContent.test(cells.at(-1))) cells.pop();
  return cells.length;
}

class ReplyTokenizer extends Tokenizer {
  // Marked pads every row to the header width and drops extra cells. Check
  // only actual table candidates, before it allocates and queues those cells.
  remainingCells = 1024;

  table(src) {
    const { tableHeader, tableDelimiter, tableAlignChars, tableRowBlankLine, tableContent } = this.rules.other;
    const header = tableHeader.exec(src);
    if (!header || !tableDelimiter.test(header[2])) return;
    const columns = header[2].replace(tableAlignChars, '').split('|').length;
    if (cellCount(header[1], tableContent) !== columns) return;
    const match = this.rules.block.table.exec(src);
    if (!match) return;
    const rows = tableContent.test(match[3] ?? '') ? match[3].replace(tableRowBlankLine, '').split('\n') : [];
    const cells = columns * (1 + rows.length);
    if (cells > this.remainingCells || rows.some((row) => cellCount(row, tableContent) > columns)) {
      return { type: 'rawTable', raw: match[0].replace(/\n+$/, '') };
    }
    this.remainingCells -= cells;
    return super.table(src);
  }

  // Chinese prose often omits the space after a bold label ending in a
  // punctuation mark (e.g. **状态：**正常). Use Marked's mask so asterisks
  // inside code, links and escapes cannot close the label.
  emStrong(src, masked, previous = '') {
    if (src.startsWith('**') && previous !== '*') {
      const match = /^\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*(?!\*)/.exec(masked.slice(-src.length));
      if (match) {
        const raw = src.slice(0, match[0].length);
        const text = raw.slice(2, -2);
        if (text.endsWith('：') || /\p{Script=Han}[\p{P}\p{S}]/u.test(previous + text[0])
            || /[\p{P}\p{S}]\p{Script=Han}/u.test(text.at(-1) + src.slice(raw.length, raw.length + 1))) {
          return { type: 'strong', raw, text, tokens: this.lexer.inlineTokens(text) };
        }
      }
    }
    return super.emStrong(src, masked, previous);
  }

  // Only shorten bare URLs. Explicit links may contain punctuation by design.
  url(src) {
    const token = super.url(src);
    if (!token || !/^https?:\/\//i.test(token.href)) return token;
    const end = token.raw.search(/[，。；：！？、（）「」『』【】《》“”‘’]/);
    return end < 0 ? token : super.url(token.raw.slice(0, end));
  }
}

// Decode common names once, without passing message content to an HTML parser.
// Marked already handles numeric references in prose.
const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  times: '×', divide: '÷', plusmn: '±', minus: '−', le: '≤', ge: '≥', ne: '≠', asymp: '≈',
  larr: '←', rarr: '→', harr: '↔', uarr: '↑', darr: '↓', deg: '°',
};
const entityPattern = new RegExp(`&(${Object.keys(entities).join('|')});`, 'g');
function decodeText(text) {
  return text.replace(entityPattern, (_, name) => entities[name]);
}

// Use the lexer only. Model output never becomes HTML, arbitrary attributes or
// image requests. Only explicit web destinations can open a browser tab.
function webLink(href) {
  if (!/^https?:\/\//i.test(href) || /[\s\u0000-\u001f\u007f\\]/.test(href)) return null;
  try {
    const url = new URL(href);
    if (!url.username && !url.password) return url.href;
  } catch { /* malformed URL */ }
  return null;
}

// Keep source locations readable as text. A colon is only allowed in a final
// line/column suffix, and a bare filename needs an extension.
function filePath(destination) {
  const path = destination.replace(/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/, '');
  if (!path || path !== path.trim() || path.startsWith('//') || path.endsWith('/') || /[\\:?#\u0000-\u001f\u007f]/.test(path)) return null;
  return path.includes('/') || /\.[\w+-]+$/.test(path) ? path : null;
}

// Compare equivalent references without changing the visible path or losing
// a label that points to a different line.
function locationKey(text) {
  return text.replace(/^\.\//, '').replace(/#L(\d+)C(\d+)$/, ':$1:$2').replace(/#L(\d+)$/, ':$1');
}

function showFile(label, path, destination) {
  const text = locationKey(label.textContent);
  const full = locationKey(destination);
  const variants = [locationKey(path), full, full.replace(/(:\d+):\d+$/, '$1')];
  if (variants.some((value) => value === text || value.endsWith(`/${text}`))) label.replaceChildren();
  else if (text) label.append(' ');
  const code = child(label, 'code', 'md-file');
  // Prefer a break before the filename so the line number stays beside it.
  const start = destination.lastIndexOf('/') + 1;
  if (start) {
    code.append(destination.slice(0, start));
    child(code, 'wbr');
  }
  code.append(destination.slice(start));
}

function child(parent, tag, className) {
  const node = parent.ownerDocument.createElement(tag);
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function region(parent, tag, label) {
  const node = child(parent, tag, 'md-scroll');
  node.tabIndex = 0;
  node.setAttribute('role', 'region');
  node.setAttribute('aria-label', label);
  return node;
}

// Follow just the trailing block through quotes and lists. Marked strips
// container prefixes from raw fences, but also accepts an unclosed fence at EOF.
function incompleteCode(tokens) {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    if (token.type === 'space') continue;
    if (token.type === 'list') return incompleteCode(token.items.at(-1).tokens);
    if (token.type === 'blockquote') return incompleteCode(token.tokens);
    if (token.type !== 'code') return null;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1];
    const close = /\n {0,3}(`{3,}|~{3,})[ \t]*\n?$/.exec(token.raw)?.[1];
    return open && close?.startsWith(open) ? null : token;
  }
  return null;
}

function codeBlock(parent, { lang, text }, { onCopyCode, highlights, incomplete }) {
  // Remove just the final separator, keeping any intentional blank lines.
  if (text.endsWith('\n')) text = text.slice(0, -1);
  const language = lang?.match(/^([a-z0-9_+#.-]{1,24})(?:\s|$)/i)?.[1].toLowerCase() || '';
  const block = child(parent, 'div', 'md-code');
  const bar = child(block, 'div', 'md-code-bar');
  child(bar, 'span').textContent = language || '代码';
  const code = child(region(block, 'pre', '代码'), 'code');
  colorCode(code, text, language, highlights);
  if (incomplete) {
    child(bar, 'span', 'md-code-warning').textContent = incomplete;
  } else if (onCopyCode && text) {
    const button = child(bar, 'button', 'text-button');
    button.type = 'button';
    button.textContent = '复制';
    button.setAttribute('aria-label', '复制代码');
    button.addEventListener('click', () => onCopyCode(code));
  }
  return code.childElementCount;
}

function renderReply(article, { text, truncated, streaming }, onCopyCode) {
  // Optional color spans must never exhaust the budget for Markdown structure.
  let remaining = 2048;
  let highlights = 2048;
  let partial;

  function render(parent, tokens, depth = 0) {
    if (depth > 12) throw new RangeError('Markdown depth');
    for (const token of tokens) {
      if (--remaining < 0) throw new RangeError('Markdown size');
      switch (token.type) {
        case 'space': case 'def': case 'checkbox': break;
        case 'text':
          if (token.tokens) render(parent, token.tokens, depth + 1);
          else parent.append(decodeText(token.text));
          break;
        case 'paragraph': case 'heading': case 'blockquote': case 'strong': case 'em': case 'del': {
          let tag = token.type;
          if (tag === 'heading') tag = `h${token.depth}`;
          else if (tag === 'paragraph') tag = 'p';
          render(child(parent, tag), token.tokens, depth + 1);
          break;
        }
        case 'br': case 'hr': child(parent, token.type); break;
        case 'codespan': child(parent, 'code').textContent = token.text; break;
        case 'code':
          remaining -= 5; // Toolbar, language, button, pre and code.
          if (remaining < 0) throw new RangeError('Markdown code size');
          highlights -= codeBlock(parent, token, {
            onCopyCode, highlights, incomplete: token === partial && (truncated ? '代码已截断' : '代码生成中'),
          });
          break;
        case 'list': {
          const list = child(parent, token.ordered ? 'ol' : 'ul');
          if (token.ordered && token.start !== 1) list.start = token.start;
          for (const item of token.items) {
            const li = child(list, 'li');
            if (item.task) {
              li.className = 'md-task';
              const check = child(li, 'span', item.checked ? 'md-check done' : 'md-check');
              check.setAttribute('role', 'img');
              check.setAttribute('aria-label', item.checked ? '已完成' : '未完成');
            }
            render(li, item.tokens, depth + 1);
          }
          break;
        }
        case 'rawTable':
          region(parent, 'pre', '表格原文').textContent = token.raw;
          break;
        case 'table': {
          const table = child(region(parent, 'div', '表格'), 'table');
          const head = child(table, 'thead');
          const body = child(table, 'tbody');
          for (const row of [token.header, ...token.rows]) {
            const header = row === token.header;
            const tr = child(header ? head : body, 'tr');
            for (const cell of row) {
              const td = child(tr, header ? 'th' : 'td');
              if (header) td.scope = 'col';
              if (cell.align) td.dataset.align = cell.align;
              render(td, cell.tokens, depth + 1);
            }
          }
          break;
        }
        case 'link': {
          // An autolink inside a label must not introduce another destination.
          if (parent.closest('.md-link')) {
            render(parent, token.tokens, depth + 1);
            break;
          }
          const destination = decodeText(token.href);
          const href = webLink(destination);
          const path = href ? null : filePath(destination);
          const label = child(parent, href ? 'a' : 'span', 'md-link');
          if (href) {
            label.href = href;
            label.target = '_blank';
            label.rel = 'noopener noreferrer nofollow';
            if (token.title) label.title = decodeText(token.title);
          }
          if (token.tokens.length) render(label, token.tokens, depth + 1);
          else if (!path) label.textContent = href ? destination : '[链接]';
          if (path) showFile(label, path, destination);
          break;
        }
        case 'image': parent.append(token.text ? `[图片：${token.text}]` : '[图片]'); break;
        case 'html':
          if (token.block) child(parent, 'p').textContent = token.text;
          else if (/^<br\s*\/?>$/i.test(token.text)) child(parent, 'br');
          else parent.append(token.text);
          break;
        default: parent.append(token.text ?? token.raw);
      }
    }
  }

  try {
    const tokens = lexer(text, { gfm: true, tokenizer: new ReplyTokenizer() });
    if (truncated || streaming) partial = incompleteCode(tokens);
    render(article, tokens);
    if (!article.hasChildNodes()) child(article, 'p').textContent = text;
  } catch {
    // A malformed or unusually large reply must not break the other turns.
    article.replaceChildren();
    child(article, 'p').textContent = text;
  }
}

export function messageLabel({ role, kind, streaming }) {
  if (role === 'user') return '你';
  if (kind === 'tool') return '工具状态';
  const label = kind === 'progress' ? 'Codex 进度' : 'Codex';
  return streaming ? `${label}（生成中）` : label;
}

function renderMessage(document, message, onCopyCode) {
  const { role, text, kind, status, truncated } = message;
  const article = document.createElement('article');
  article.dataset.role = role;
  article.setAttribute('aria-label', messageLabel(message));
  if (role === 'user') article.textContent = text;
  else if (kind === 'tool') {
    article.dataset.kind = 'tool';
    if (['inProgress', 'completed', 'failed', 'declined', 'interrupted'].includes(status)) article.dataset.status = status;
    article.textContent = text;
  } else {
    renderReply(article, message, onCopyCode);
    if (kind === 'progress') {
      article.dataset.kind = 'progress';
      const label = document.createElement('span');
      label.className = 'progress-label';
      label.textContent = '进度';
      label.setAttribute('aria-hidden', 'true');
      article.prepend(label);
    }
  }
  if (truncated) child(article, 'small').textContent = '消息已截断';
  return article;
}

// Keep unchanged articles attached so selection and horizontal scrolling survive
// new updates, including when the oldest message leaves the bounded window.
const rendered = new WeakMap();

export function renderConversation(container, conversation, onCopyCode) {
  const previous = [...container.children];
  const next = [];
  for (const message of conversation.messages) {
    const { role, text } = message;
    if (role !== 'user' && role !== 'assistant') continue;
    if (typeof text !== 'string' || !text.trim()) continue;
    const signature = JSON.stringify(message);
    const index = previous.findIndex((node) => {
      const cached = rendered.get(node);
      return cached?.signature === signature && cached.onCopyCode === onCopyCode;
    });
    if (index >= 0) next.push(previous.splice(index, 1)[0]);
    else {
      const article = renderMessage(container.ownerDocument, message, onCopyCode);
      rendered.set(article, { signature, onCopyCode });
      next.push(article);
    }
  }
  let changed = previous.length > 0;
  for (const node of previous) node.remove();
  for (const [i, node] of next.entries()) {
    if (container.children[i] === node) continue;
    container.insertBefore(node, container.children[i] ?? null);
    changed = true;
  }
  return changed;
}
