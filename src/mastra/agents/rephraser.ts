import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S1: says the idea back in plain language, with a concept map (planning/05-agents-tools-judges.md). */
export const rephraser = new Agent({
  id: 'rephraser',
  name: 'Rephraser',
  instructions: loadPrompt('rephraser'),
  model: () => getModel('generator'),
})
