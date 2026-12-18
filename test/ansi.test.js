import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { ansiToText, parseAnsi, renderAnsi } from '../public/ansi.js';

test('ANSI parser preserves text and common foreground styles', () => {
  const segments = parseAnsi('\u001b[1;31mblocked\u001b[0m\nnext');
  assert.deepEqual(segments, [
    {
      text: 'blocked',
      style: {
        foreground: '#cd3131',
        background: null,
        bold: true,
        dim: false,
        italic: false,
        underline: false,
        inverse: false,
        strike: false,
      },
    },
    {
      text: '\nnext',
      style: {
        foreground: null,
        background: null,
        bold: false,
        dim: false,
        italic: false,
        underline: false,
        inverse: false,
        strike: false,
      },
    },
  ]);
});

test('ANSI parser supports indexed and true-color styles with resets', () => {
  const segments = parseAnsi('\u001b[38;5;202morange\u001b[48;2;1;2;3m bg\u001b[39;49m plain');
  assert.equal(segments[0].style.foreground, 'rgb(255, 95, 0)');
  assert.equal(segments[1].style.foreground, 'rgb(255, 95, 0)');
  assert.equal(segments[1].style.background, 'rgb(1, 2, 3)');
  assert.equal(segments[2].style.foreground, null);
  assert.equal(segments[2].style.background, null);
  assert.equal(ansiToText('\u001b[4mchoose\u001b[24m: \u001b[2Kready'), 'choose: ready');
});

test('ANSI parser removes OSC and unsupported terminal controls for safe clipboard text', () => {
  const input = 'before\u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007 after\u001b[2J\u001b[?25l';
  assert.equal(ansiToText(input), 'beforelink after');
  assert.doesNotMatch(ansiToText(input), /https?:|\u001b|\u0007/);
});

function render(t, input) {
  const dom = new JSDOM('<pre></pre>');
  t.after(() => dom.window.close());
  const output = dom.window.document.querySelector('pre');
  renderAnsi(output, input);
  assert.equal(output.textContent, ansiToText(input));
  return output;
}

test('ANSI emphasis inherits the theme and inverse uses system colors', (t) => {
  const output = render(t, 'raw\u001b[1;4m<img>\u001b[0;7minverse');
  assert.equal(output.querySelector('img'), null);
  const [bold, inverse] = output.children;
  assert.equal(bold.style.fontWeight, '700');
  assert.equal(bold.style.textDecoration, 'underline');
  assert.equal(bold.style.color, '');
  assert.equal(inverse.style.color.toLowerCase(), 'canvas');
  assert.equal(inverse.style.backgroundColor.toLowerCase(), 'canvastext');
});

test('ANSI colors remain legible across theme switches without repainting the output', (t) => {
  const output = render(t, '\u001b[30mblack\u001b[97mwhite\u001b[38;5;226myellow\u001b[38;2;1;1;1mnear black');
  const [black, white, yellow, nearBlack] = output.children;
  for (const span of output.children) {
    assert.equal(span.style.color, 'light-dark(var(--ansi-on-light), var(--ansi-on-dark))');
    assert.notEqual(span.style.getPropertyValue('--ansi-on-light'), span.style.getPropertyValue('--ansi-on-dark'));
  }
  assert.equal(black.style.getPropertyValue('--ansi-on-light'), '#000000');
  assert.equal(white.style.getPropertyValue('--ansi-on-dark'), '#ffffff');
  assert.equal(yellow.style.getPropertyValue('--ansi-on-dark'), 'rgb(255, 255, 0)');
  assert.equal(nearBlack.style.getPropertyValue('--ansi-on-light'), 'rgb(1, 1, 1)');
});

test('explicit backgrounds choose readable ink and preserve contrasting pairs', (t) => {
  const output = render(t, '\u001b[47mwhite\u001b[30;40mblack\u001b[31;47;7mreversed\u001b[0;37;40mcontrast');
  const [white, black, reversed, contrast] = output.children;
  assert.equal(white.style.color, 'rgb(0, 0, 0)');
  assert.notEqual(black.style.color, black.style.backgroundColor);
  assert.equal(reversed.style.backgroundColor, 'rgb(205, 49, 49)');
  assert.equal(contrast.style.color, 'rgb(229, 229, 229)');
  assert.equal(contrast.style.backgroundColor, 'rgb(0, 0, 0)');
});

test('dim retains contrast on colored or inverse runs', (t) => {
  const output = render(t, '\x1b[2mplain\x1b[31mred\x1b[39;44mblue\x1b[49;7minverse');
  const [plain, red, blue, inverse] = output.children;
  assert.equal(plain.style.opacity, '0.72');
  for (const span of [red, blue, inverse]) assert.equal(span.style.opacity, '');
});
