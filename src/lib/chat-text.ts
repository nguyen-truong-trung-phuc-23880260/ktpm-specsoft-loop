/** Splits a chat reply at card keys ("FR-3"), so the panel can link them. Only keys that exist. */
export function splitCardKeys(text: string, keys: Set<string>): { text: string; key?: string }[] {
  return text
    .split(/\b([A-Z]{1,4}-\d+)\b/)
    .map((part, i) => (i % 2 && keys.has(part) ? { text: part, key: part } : { text: part }))
    .filter((p) => p.text)
}

/** Takes the complete Server-Sent Events out of `buffer`; `rest` waits for more bytes. */
export function readEvents(buffer: string): { events: unknown[]; rest: string } {
  const blocks = buffer.split('\n\n')
  const rest = blocks.pop() ?? ''
  const events = blocks.flatMap((block) => {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6))
      .join('\n')
    return data ? [JSON.parse(data) as unknown] : []
  })
  return { events, rest }
}
