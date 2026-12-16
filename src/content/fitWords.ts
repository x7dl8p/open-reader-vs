/**
 * Webview code that shrinks any single word too wide for its line, so a large text
 * size never makes the reader scroll sideways. Only the offending word changes size.
 * Safe to run again after a resize or a settings change.
 */
export const FIT_WORDS_JS = String.raw`
function fitWords(root) {
  root.querySelectorAll('.fit-word').forEach((span) => span.replaceWith(...span.childNodes));
  root.querySelectorAll('[data-fit-indent]').forEach((el) => { el.style.textIndent = ''; delete el.dataset.fitIndent; });
  root.normalize();
  const indented = new Set();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) { nodes.push(walker.currentNode); }
  for (const node of nodes) {
    const block = node.parentElement.closest('h1,h2,h3,h4,h5,h6,p,li,blockquote,div');
    if (!block || block.scrollWidth <= block.clientWidth + 1) { continue; }
    const style = getComputedStyle(block);
    const room = block.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (room <= 0) { continue; }
    if (parseFloat(style.textIndent) > 0) { indented.add(block); }
    // Last word first, so wrapping one leaves the offsets of the earlier ones valid.
    for (const match of [...node.data.matchAll(/[^\s-]+-?/g)].reverse()) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      let width = range.getBoundingClientRect().width;
      if (width <= room) { continue; }
      const span = document.createElement('span');
      span.className = 'fit-word';
      range.surroundContents(span);
      let size = parseFloat(getComputedStyle(span).fontSize);
      // Letter spacing does not scale with the font, so one pass can fall just short.
      for (let pass = 0; pass < 3 && width > room; pass++) {
        size = Math.floor(size * (room / width) * 10) / 10;
        span.style.fontSize = size + 'px';
        width = span.getBoundingClientRect().width;
      }
    }
  }
  // With every word sized to fit, only the first-line indent can still push one out.
  for (const block of indented) {
    if (block.scrollWidth > block.clientWidth + 1) {
      block.style.textIndent = '0';
      block.dataset.fitIndent = '';
    }
  }
}`;
