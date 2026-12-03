import {marked, renderMath} from '../../math-markdown.js';
import DOMPurify from '../../vendor/purify.js';
import {copyButton} from '../../message-ui.js';

export function renderMarkdownToElement(container, value) {
  const renderer = new marked.Renderer();
  const link = renderer.link;
  renderer.link = function(token) {
    if (/^file:\/\/\//i.test(token.href)) {
      const anchor = document.createElement('a');
      anchor.href = '#file-preview';
      anchor.dataset.fileCite = token.href.replace(/#L\d+(?:-L?\d+)?$/i, '');
      anchor.textContent = token.text;
      return anchor.outerHTML;
    }
    return link.call(this, token);
  };
  const html = marked.parse(String(value || ''), {renderer, breaks:true});
  container.innerHTML = DOMPurify.sanitize(html, {
    USE_PROFILES:{html:true},
    FORBID_TAGS:['style','form','input','button','iframe'],
    FORBID_ATTR:['style'],
  });
  renderMath(container);

  for (const anchor of container.querySelectorAll('a[href]')) {
    if (anchor.dataset.artifactPath) anchor.dataset.fileCite = anchor.dataset.artifactPath;
    if (anchor.dataset.fileCite) anchor.classList.add('file-citation');
    else if (/^https?:/i.test(anchor.protocol) && anchor.origin !== location.origin) {
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    }
  }
  for (const pre of container.querySelectorAll('pre')) {
    const wrap = document.createElement('div');
    wrap.className = 'code-wrap';
    const copy = copyButton(pre.textContent, '复制代码');
    copy.classList.add('copy-code');
    pre.replaceWith(wrap);
    wrap.append(pre, copy);
  }
}

export function formatCompactTokens(n) {
  const val = Number(n || 0);
  if (val >= 1_000_000) return (val / 1_000_000).toFixed(2) + 'M';
  if (val >= 1_000) return (val / 1_000).toFixed(1) + 'k';
  return String(val);
}

export function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatShortBytes(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}
