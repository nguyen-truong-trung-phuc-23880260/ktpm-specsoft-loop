import { db } from '../client'
import type { Prisma } from '@/generated/prisma/client'

export type ChatFocus = { cardId?: string; decisionId?: string }

export type ChatMessageView = {
  id: string
  role: 'user' | 'assistant'
  content: string
  focus: ChatFocus | null
  interrupted: boolean
  createdAt: string
}

export async function addMessage(data: {
  id?: string
  projectId: string
  role: 'user' | 'assistant'
  content: string
  focus?: ChatFocus
  interrupted?: boolean
}) {
  return db().chatMessage.create({ data: { ...data, focus: data.focus as Prisma.InputJsonValue | undefined } })
}

/** Oldest first; `limit` keeps the newest ones. */
export async function listMessages(projectId: string, limit?: number): Promise<ChatMessageView[]> {
  const rows = await db().chatMessage.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: limit })
  return rows.reverse().map((r) => ({
    id: r.id,
    role: r.role as ChatMessageView['role'],
    content: r.content,
    focus: r.focus as ChatFocus | null,
    interrupted: r.interrupted,
    createdAt: r.createdAt.toISOString(),
  }))
}
