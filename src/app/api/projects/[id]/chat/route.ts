import type { NextRequest } from 'next/server'
import { listProposals } from '@/chat/proposals'
import { ChatInput, startChatReply, type ChatEvent } from '@/chat/service'
import { listMessages } from '@/db/repo/chat'
import { getProject } from '@/db/repo/projects'
import { handle, parseBody } from '@/lib/api'

/** The conversation so far, with the proposals made in it. */
export async function GET(_req: NextRequest, ctx: RouteContext<'/api/projects/[id]/chat'>) {
  const { id } = await ctx.params
  return handle(async () => {
    await getProject(id)
    const [messages, proposals] = await Promise.all([listMessages(id), listProposals(id)])
    return Response.json({ messages, proposals })
  })
}

/** Sends a message; the reply streams back as Server-Sent Events. Closing the request stops it. */
export async function POST(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/chat'>) {
  const { id } = await ctx.params
  return handle(async () => {
    const reply = await startChatReply(id, await parseBody(req, ChatInput))

    const stop = new AbortController()
    req.signal.addEventListener('abort', () => stop.abort())
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const emit = (event: ChatEvent) => {
          try {
            controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`))
          } catch {
            // the sender is gone; the reply is still saved
          }
        }
        // Not awaited: the response starts now, and saving must not depend on the sender staying.
        void reply
          .run(emit, stop.signal)
          .catch((error) => {
            console.error(error)
            emit({ type: 'error', message: 'The reply could not be saved.' })
          })
          .finally(() => {
            try {
              controller.close()
            } catch {
              // already closed
            }
          })
      },
      cancel() {
        stop.abort()
      },
    })

    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' },
    })
  })
}
