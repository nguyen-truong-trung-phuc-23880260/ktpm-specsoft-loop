import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** Answers decision points in `simulated` mode, using a hidden intent profile (planning/06-evaluation.md). */
export const simulatedUser = new Agent({
  id: 'simulated-user',
  name: 'Simulated user',
  instructions: loadPrompt('simulated-user'),
  model: () => getModel('fast'),
})
