import { describe, expect, it } from 'vitest'
import { readEvents, splitCardKeys } from '@/lib/chat-text'

describe('chat text', () => {
  it('links only the card keys that exist', () => {
    expect(splitCardKeys('FR-3 and UTF-8 change F-1.', new Set(['FR-3', 'F-1']))).toEqual([
      { text: 'FR-3', key: 'FR-3' },
      { text: ' and ' },
      { text: 'UTF-8' },
      { text: ' change ' },
      { text: 'F-1', key: 'F-1' },
      { text: '.' },
    ])
  })

  it('reads complete events and keeps an unfinished one', () => {
    const { events, rest } = readEvents('event: text\ndata: {"a":1}\n\n: keep-alive\n\nevent: done\ndata: {"b"')
    expect(events).toEqual([{ a: 1 }])
    expect(rest).toBe('event: done\ndata: {"b"')
  })
})
