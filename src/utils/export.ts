/** Sanitize a note or board title into a safe download filename. */
export function sanitizeFilename(name: string): string {
  const cleaned = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, ' ');
  return cleaned || 'untitled';
}

/** Trigger a browser download for the given Blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function markdownToBasicHtml(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];
  let inCode = false;

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      out.push(inCode ? '</code></pre>' : '<pre><code>');
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out.push(escapeHtml(line) + '\n');
      continue;
    }
    if (/^###\s+/.test(line)) {
      out.push(`<h3>${escapeHtml(line.replace(/^###\s+/, ''))}</h3>`);
    } else if (/^##\s+/.test(line)) {
      out.push(`<h2>${escapeHtml(line.replace(/^##\s+/, ''))}</h2>`);
    } else if (/^#\s+/.test(line)) {
      out.push(`<h1>${escapeHtml(line.replace(/^#\s+/, ''))}</h1>`);
    } else if (/^>\s+/.test(line)) {
      out.push(`<blockquote>${escapeHtml(line.replace(/^>\s+/, ''))}</blockquote>`);
    } else if (/^[-*]\s+/.test(line)) {
      out.push(`<li>${escapeHtml(line.replace(/^[-*]\s+/, ''))}</li>`);
    } else if (line.trim() === '') {
      out.push('<br />');
    } else {
      out.push(`<p>${escapeHtml(line)}</p>`);
    }
  }
  if (inCode) out.push('</code></pre>');
  return out.join('\n');
}

function buildNoteHtmlDocument(title: string, content: string): string {
  const safeTitle = escapeHtml(title);
  const body = markdownToBasicHtml(content);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 740px; margin: 48px auto; padding: 0 24px; line-height: 1.65; color: #1e293b; }
    h1, h2, h3 { margin-top: 1.4em; line-height: 1.3; }
    pre { background: #f1f5f9; padding: 12px 16px; border-radius: 6px; overflow-x: auto; }
    blockquote { border-left: 3px solid #94a3b8; margin: 1em 0; padding-left: 14px; color: #475569; }
    li { margin-left: 20px; }
  </style>
</head>
<body>
  <h1>${safeTitle}</h1>
  ${body}
</body>
</html>`;
}

/** Export a note as a plain Markdown (.md) file. */
export function exportNoteMarkdown(title: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  downloadBlob(blob, `${sanitizeFilename(title)}.md`);
}

/** Export a note as a standalone HTML (.html) file. */
export function exportNoteHtml(title: string, content: string): void {
  const html = buildNoteHtmlDocument(title, content);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  downloadBlob(blob, `${sanitizeFilename(title)}.html`);
}

/** Open a clean print view for saving the note as PDF. */
export function printNoteToPdf(title: string, content: string): void {
  const win = window.open('', '_blank', 'width=840,height=720');
  if (!win) return;
  win.document.open();
  win.document.write(buildNoteHtmlDocument(title, content));
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 200);
}
