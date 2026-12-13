import type { RenderedSection } from '@/domain/render-spec'
import { parseBlocks, parseSpans } from './spec-markdown'

/**
 * The spec as one self-contained page for printing. All text is escaped, and the page may load
 * nothing: it is built from text that models and web pages wrote.
 */

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function inline(text: string): string {
  return parseSpans(text)
    .map((span) => {
      if (span.kind === 'bold') return `<strong>${escape(span.text)}</strong>`
      if (span.kind === 'italic') return `<em>${escape(span.text)}</em>`
      if (span.kind === 'link') return `<a href="${escape(span.url)}">${escape(span.text)}</a>`
      return escape(span.text)
    })
    .join('')
}

function body(markdown: string): string {
  return parseBlocks(markdown)
    .map((block) => {
      if (block.kind === 'heading') return `<h3>${inline(block.text)}</h3>`
      if (block.kind === 'paragraph') return `<p>${inline(block.text)}</p>`
      if (block.kind === 'list') {
        return `<ul>${block.items.map((item) => `<li class="d${Math.min(item.depth, 2)}">${inline(item.text)}</li>`).join('')}</ul>`
      }
      const row = (cells: string[], tag: string) => `<tr>${cells.map((c) => `<${tag}${c === '**none**' ? ' class="hole"' : ''}>${inline(c)}</${tag}>`).join('')}</tr>`
      return `<table><thead>${row(block.head, 'th')}</thead><tbody>${block.rows.map((r) => row(r, 'td')).join('')}</tbody></table>`
    })
    .join('\n')
}

const STYLE = `
@page { size: A4; margin: 18mm 16mm; }
body { font: 10.5pt/1.45 system-ui, 'Segoe UI', sans-serif; color: #111; }
h1 { font-size: 20pt; margin: 0 0 4pt; }
h2 { font-size: 13pt; border-bottom: 1px solid #999; margin: 18pt 0 6pt; break-after: avoid; }
h3 { font-size: 11pt; margin: 10pt 0 4pt; break-after: avoid; }
ul { padding-left: 16pt; margin: 4pt 0; }
li { margin: 2pt 0; }
li.d1 { margin-left: 14pt; color: #444; }
li.d2 { margin-left: 28pt; color: #444; }
table { border-collapse: collapse; width: 100%; font-size: 9.5pt; }
th, td { border: 1px solid #999; padding: 3pt 5pt; text-align: left; vertical-align: top; }
td.hole { background: #fde2e2; }
a { color: inherit; overflow-wrap: anywhere; }
.note { color: #555; }
`

export function specHtml(title: string, sections: RenderedSection[], note?: string): string {
  const parts = sections.map((s, i) => `<section><h2>${i + 1}. ${escape(s.title)}</h2>\n${body(s.markdown)}</section>`)
  return [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    `<title>${escape(title)}</title><style>${STYLE}</style></head><body>`,
    `<h1>${escape(title)}</h1>`,
    note ? `<p class="note">${escape(note)}</p>` : '',
    ...parts,
    '</body></html>',
  ].join('\n')
}
