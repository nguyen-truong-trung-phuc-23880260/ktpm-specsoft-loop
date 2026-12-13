import { createStep, createWorkflow } from '@mastra/core/workflows'
import { baselineWriter } from '../../agents/evaluation'
import { callText } from '../shared/call-agent'
import { createEvalProject, usageOf, VariantInput, VariantOutput } from './shared'

/** What the writers of both baselines are told about the idea: the same as the pipeline gets. */
export function brief(input: VariantInput): string {
  const resources = Object.entries(input.resources ?? {}).map(([name, value]) => `- ${name}: ${[value].flat().join(', ')}`)
  return `The user's idea:\n${input.idea}\n\nWhat the user can spend:\n${resources.join('\n') || '(nothing was said)'}`
}

const write = createStep({
  id: 'write-spec',
  inputSchema: VariantInput,
  outputSchema: VariantOutput,
  execute: async ({ inputData }) => {
    const startedAt = Date.now()
    const project = await createEvalProject('B1', inputData)
    const markdown = await callText(baselineWriter, { role: 'generator', prompt: brief(inputData), projectId: project.id, stage: 'b1' })
    return {
      variant: 'B1',
      projectId: project.id,
      completed: true,
      title: project.title,
      markdown,
      spec: null,
      usage: await usageOf(project.id, startedAt),
      questions: { asked: 0, assumed: 0, changed: 0 },
      judging: null,
    }
  },
})

/** B1: one generator call writes the whole spec from the idea. No research, checks, questions or judges. */
export const baselineSingleShot = createWorkflow({ id: 'baseline-single-shot', inputSchema: VariantInput, outputSchema: VariantOutput })
  .then(write)
  .commit()
