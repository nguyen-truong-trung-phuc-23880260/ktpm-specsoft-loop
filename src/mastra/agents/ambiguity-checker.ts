import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S2 (and S5): finds ambiguous, missing or conflicting cards and phrases the question to ask. */
export const ambiguityChecker = new Agent({
  id: 'ambiguity-checker',
  name: 'Ambiguity checker',
  instructions: loadPrompt('ambiguity-checker'),
  model: () => getModel('generator'),
})
