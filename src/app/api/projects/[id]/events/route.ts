import type { NextRequest } from 'next/server'
import { getProject } from '@/db/repo/projects'
import { handle } from '@/lib/api'
import { subscribe } from '@/orchestrator/events'

const HEARTBEAT_MS = 25_000

/** Server-Sent Events for one project: progress, pending decisions, finished stages, data changes. */
export async function GET(req: NextRequest, ctx: RouteContext<'/api/projects/[id]/events'>) {
  const { id } = await ctx.params
  return handle(async () => {
    await getProject(id)

    const encoder = new TextEncoder()
    let cleanup = () => {}
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (chunk: string) => controller.enqueue(encoder.encode(chunk))
        const unsubscribe = subscribe(id, (event) => send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`))
        const heartbeat = setInterval(() => send(': keep-alive\n\n'), HEARTBEAT_MS)
        cleanup = () => {
          clearInterval(heartbeat)
          unsubscribe()
        }
        req.signal.addEventListener('abort', () => {
          cleanup()
          try {
            controller.close()
          } catch {
            // already closed
          }
        })
        send(': connected\n\n')
      },
      cancel() {
        cleanup()
      },
    })

    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' },
    })
  })
}
