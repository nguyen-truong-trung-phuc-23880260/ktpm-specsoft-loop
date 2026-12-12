import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S3: judges whether a quote supports a statement. */
export const verifier = new Agent({
  id: 'verifier',
  name: 'VERIFIER',
  instructions: loadPrompt('verifier'),
  model: () => getModel('verifier'),
})
