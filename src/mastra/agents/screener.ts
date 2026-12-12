import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S3: scores each candidate paper for relevance. */
export const screener = new Agent({
  id: 'screener',
  name: 'SCREENER',
  instructions: loadPrompt('screener'),
  model: () => getModel('fast'),
})
