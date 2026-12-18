// Only explicit fence languages opt in. Rules are local and ordered so a
// quoted string or comment consumes any keyword-like text inside it.
const languages = new Map();
function register(names, rules) {
  // A [prefix, token] rule checks the left boundary without lookbehind.
  // Capture only the token so whitespace and separators stay uncolored.
  const patterns = Object.entries(rules).map(([kind, rule]) => {
    const [prefix, token] = Array.isArray(rule) ? rule : [null, rule];
    return `${prefix?.source ?? ''}(?<${kind}>${token.source})`;
  });
  const pattern = new RegExp(patterns.join('|'), 'gm');
  for (const name of names) languages.set(name, pattern);
}

const number = /\b(?:0x[\da-fA-F]+|0b[01]+|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)\b/;
const call = /\b[a-zA-Z_]\w*(?=[ \t]*\()/;
const quoted = /"(?:[^"\\\r\n]|\\.)*"?|'(?:[^'\\\r\n]|\\.)*'?/;

register(['js', 'jsx', 'javascript', 'ts', 'tsx', 'typescript', 'mjs', 'cjs'], {
  comment: /\/\/.*|\/\*[\s\S]*?(?:\*\/|(?![\s\S]))/,
  string: /"(?:[^"\\\r\n]|\\.)*"?|'(?:[^'\\\r\n]|\\.)*'?|`(?:[^`\\]|\\[\s\S])*`?/,
  keyword: /\b(?:as|async|await|break|case|catch|class|const|continue|default|delete|do|else|export|extends|false|finally|for|from|function|if|import|in|instanceof|interface|let|new|null|of|return|static|switch|this|throw|true|try|type|typeof|undefined|var|while|yield)\b/,
  function: call,
  number,
});
register(['py', 'python', 'python3'], {
  comment: /#.*/,
  string: quoted,
  keyword: /\b(?:and|as|assert|async|await|break|case|class|continue|def|del|elif|else|except|False|finally|for|from|if|import|in|is|lambda|match|None|not|or|pass|raise|return|True|try|while|with|yield)\b/,
  function: call,
  number,
});
register(['json'], {
  string: /"(?:[^"\\\r\n]|\\.)*"?/,
  keyword: /\b(?:false|true|null)\b/,
  number,
});
const shellKeyword = /\b(?:case|cd|do|done|echo|elif|else|esac|exit|export|fi|for|function|if|in|local|printf|return|set|then|while)\b/;
// In `cmd|echo`, let the keyword rule match `echo` at the next position.
const commandStart = new RegExp(`(?:^|[;|&])(?!${shellKeyword.source})`);
register(['sh', 'bash', 'shell', 'zsh'], {
  comment: [/(?:^|\s)/, /#.*/],
  string: quoted,
  keyword: shellKeyword,
  function: [commandStart, /[ \t]*(?:\$[ \t]+)?[a-zA-Z_][\w.-]*/],
  number,
});
register(['diff', 'patch'], {
  comment: /^(?:diff |index |--- |\+\+\+ |@@).*/,
  insert: /^\+.*/,
  delete: /^-.*/,
});

export function colorCode(code, text, language, maxTokens = 256) {
  const pattern = languages.get(language);
  const limit = Number.isInteger(maxTokens) ? Math.min(256, maxTokens) : 0;
  if (!pattern || text.length > 8192 || limit <= 0) {
    code.textContent = text;
    return;
  }
  // Bound work on mobile before creating any DOM nodes.
  const tokens = [];
  for (const match of text.matchAll(pattern)) {
    if (tokens.length === limit) {
      code.textContent = text;
      return;
    }
    tokens.push(match);
  }
  let offset = 0;
  for (const { 0: match, index, groups } of tokens) {
    const kind = Object.keys(groups).find((key) => groups[key] !== undefined);
    const value = groups[kind];
    const start = index + match.length - value.length;
    if (start > offset) code.append(text.slice(offset, start));
    const span = code.ownerDocument.createElement('span');
    span.className = `tok-${kind}`;
    span.textContent = value;
    code.append(span);
    offset = index + match.length;
  }
  if (offset < text.length) code.append(text.slice(offset));
}
