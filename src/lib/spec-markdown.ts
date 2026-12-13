/**
 * Reads the Markdown that `render-spec.ts` writes (headings, nested lists, tables, paragraphs), so
 * the spec page can show it. It is not a general Markdown reader, and it never produces HTML.
 */

export type ListItem = { depth: number; text: string }

export type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'list'; items: ListItem[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'paragraph'; text: string }

export type Span = { kind: 'text' | 'bold' | 'italic'; text: string } | { kind: 'link'; text: string; url: string }

const cellsOf = (line: string) =>
  line
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'))

export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  for (const line of markdown.split('\n')) {
    const last = blocks.at(-1)
    const item = /^( *)- (.*)$/.exec(line)
    if (item) {
      const entry = { depth: item[1].length / 2, text: item[2] }
      if (last?.kind === 'list') last.items.push(entry)
      else blocks.push({ kind: 'list', items: [entry] })
    } else if (line.startsWith('### ')) {
      blocks.push({ kind: 'heading', text: line.slice(4) })
    } else if (line.startsWith('|') && line.endsWith('|')) {
      if (/^\|[\s:|-]+\|$/.test(line)) continue
      if (last?.kind === 'table') last.rows.push(cellsOf(line))
      else blocks.push({ kind: 'table', head: cellsOf(line), rows: [] })
    } else if (line.trim()) {
      blocks.push({ kind: 'paragraph', text: line })
    }
  }
  return blocks
}

/** Undoes the escaping the renderer applies to text from models and web pages. */
const unescape = (text: string) => text.replace(/&lt;/g, '<').replace(/!\\\[/g, '![')

const MARKS = /\*\*(.+?)\*\*|_(\([^)]*\))_|(https?:\/\/[^\s"<>]+?)(?=[),.;]*(?:\s|$))/g

export function parseSpans(text: string): Span[] {
  const whole = /^_(.+)_$/.exec(text)
  if (whole) return [{ kind: 'italic', text: unescape(whole[1]) }]
  const spans: Span[] = []
  let from = 0
  for (const match of text.matchAll(MARKS)) {
    if (match.index > from) spans.push({ kind: 'text', text: unescape(text.slice(from, match.index)) })
    const [all, bold, italic, url] = match
    if (bold !== undefined) spans.push({ kind: 'bold', text: unescape(bold) })
    else if (italic !== undefined) spans.push({ kind: 'italic', text: unescape(italic) })
    else spans.push({ kind: 'link', text: url, url })
    from = match.index + all.length
  }
  if (from < text.length) spans.push({ kind: 'text', text: unescape(text.slice(from)) })
  return spans
}
