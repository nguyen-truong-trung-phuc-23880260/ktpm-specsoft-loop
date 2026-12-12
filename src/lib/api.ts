import { ZodError, type ZodType } from 'zod'
import { CardRuleError } from '@/domain/card-rules'
import { BadRequestError, ConflictError, NotFoundError, UnavailableError, UnprocessableError } from '@/db/repo/errors'
import { getProject } from '@/db/repo/projects'

/** Placeholder until Auth.js lands: every request acts as this user. */
export const DEV_USER_ID = 'dev-user'

/** Maps repository/validation errors to HTTP responses; anything else is a 500. */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: 'Invalid input', issues: error.issues }, { status: 400 })
    if (error instanceof BadRequestError) return Response.json({ error: error.message }, { status: 400 })
    if (error instanceof UnprocessableError) return Response.json({ error: error.message }, { status: 422 })
    if (error instanceof UnavailableError) return Response.json({ error: error.message }, { status: 503 })
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 })
    if (error instanceof ConflictError || error instanceof CardRuleError) {
      return Response.json({ error: error.message }, { status: 409 })
    }
    console.error(error)
    return Response.json({ error: 'Internal error' }, { status: 500 })
  }
}

export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let json: unknown
  try {
    json = await req.json()
  } catch {
    json = undefined
  }
  return schema.parse(json)
}

/** Loads the project and returns its working version id (cards are edited there). */
export async function workingVersionId(projectId: string): Promise<string> {
  const project = await getProject(projectId)
  if (!project.currentVersionId) throw new ConflictError('The project has no working version.')
  return project.currentVersionId
}
