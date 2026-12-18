// Only render a small set of Markdown styles. All content stays in text nodes.
function appendInline(parent, text, allowBold = true) {
  const pattern = allowBold ? /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g : /`([^`\n]+)`/g;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > start) parent.append(text.slice(start, match.index));
    const element = parent.ownerDocument.createElement(match[1] ? 'code' : 'strong');
    if (match[1]) element.textContent = match[1];
    else appendInline(element, match[2], false);
    parent.append(element);
    start = match.index + match[0].length;
  }
  if (start < text.length) parent.append(text.slice(start));
}

function appendReply(article, text) {
  const document = article.ownerDocument;
  const lines = [];
  let fence = '';

  function flush() {
    if (!lines.length && !fence) return;
    const block = document.createElement(fence ? 'pre' : 'p');
    if (fence) {
      const code = document.createElement('code');
      code.textContent = lines.join('\n');
      block.tabIndex = 0;
      block.setAttribute('role', 'region');
      block.setAttribute('aria-label', '代码');
      block.append(code);
    } else {
      appendInline(block, lines.join('\n'));
    }
    article.append(block);
    lines.length = 0;
  }

  for (const line of text.split(/\r\n?|\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/s.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) {
        flush();
        fence = '';
      } else {
        lines.push(line);
      }
    } else if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      flush();
      fence = marker[1];
    } else if (!line.trim()) {
      flush();
    } else {
      lines.push(line);
    }
  }
  flush();
}

export function renderConversation(container, conversation) {
  const document = container.ownerDocument;
  const fragment = document.createDocumentFragment();
  for (const { role, text, truncated } of conversation.messages) {
    if (role !== 'user' && role !== 'assistant') continue;
    if (typeof text !== 'string' || !text.trim()) continue;
    const article = document.createElement('article');
    article.dataset.role = role;
    article.setAttribute('aria-label', role === 'user' ? '你' : 'Codex');
    if (role === 'user') article.textContent = text;
    else appendReply(article, text);
    if (truncated) {
      const note = document.createElement('small');
      note.textContent = '消息已截断';
      article.append(note);
    }
    fragment.append(article);
  }
  container.replaceChildren(fragment);
}
