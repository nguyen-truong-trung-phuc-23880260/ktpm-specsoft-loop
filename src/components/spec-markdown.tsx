import { parseBlocks, parseSpans } from '@/lib/spec-markdown'

function Text({ text }: { text: string }) {
  return parseSpans(text).map((span, i) => {
    if (span.kind === 'bold') return <strong key={i}>{span.text}</strong>
    if (span.kind === 'italic') return <em key={i} className="text-muted-foreground">{span.text}</em>
    if (span.kind === 'link') {
      return (
        <a key={i} href={span.url} target="_blank" rel="noreferrer noopener" className="break-all underline underline-offset-2">
          {span.text}
        </a>
      )
    }
    return span.text
  })
}

/** One section of the rendered spec. A hole in the traceability matrix is shown in red. */
export function SpecMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {parseBlocks(markdown).map((block, i) => {
        if (block.kind === 'heading') return <h3 key={i} className="mt-2 font-semibold"><Text text={block.text} /></h3>
        if (block.kind === 'paragraph') return <p key={i}><Text text={block.text} /></p>
        if (block.kind === 'list') {
          return (
            <ul key={i} className="flex flex-col gap-1">
              {block.items.map((item, j) => (
                <li key={j} className={item.depth ? 'list-[circle] text-muted-foreground' : 'list-disc'} style={{ marginLeft: `${1.25 + item.depth * 1.25}rem` }}>
                  <Text text={item.text} />
                </li>
              ))}
            </ul>
          )
        }
        return (
          <div key={i} className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr>
                  {block.head.map((cell, j) => (
                    <th key={j} scope="col" className="border px-2 py-1 font-semibold">
                      <Text text={cell} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, j) => (
                  <tr key={j}>
                    {row.map((cell, k) => (
                      <td key={k} className={`border px-2 py-1 align-top ${cell === '**none**' ? 'bg-red-100 text-red-900' : ''}`}>
                        <Text text={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}
