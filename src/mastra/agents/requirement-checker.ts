import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S5: finds contradictions and double meanings, and rewords vague sentences. */
export const requirementChecker = new Agent({
  id: 'requirement-checker',
  name: 'Requirement checker',
  instructions: loadPrompt('requirement-checker'),
  model: () => getModel('generator'),
})
