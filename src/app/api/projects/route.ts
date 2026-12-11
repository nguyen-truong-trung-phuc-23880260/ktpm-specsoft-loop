import { connection } from 'next/server'
import { createProject, listProjects } from '@/db/repo/projects'
import { CreateProjectInput } from '@/domain/schemas'
import { DEV_USER_ID, handle, parseBody } from '@/lib/api'

export async function GET() {
  await connection()
  return handle(async () => Response.json(await listProjects(DEV_USER_ID)))
}

export async function POST(req: Request) {
  return handle(async () => {
    const input = await parseBody(req, CreateProjectInput)
    return Response.json(await createProject(DEV_USER_ID, input), { status: 201 })
  })
}
