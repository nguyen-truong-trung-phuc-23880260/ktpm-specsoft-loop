import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S3: fills a matrix row, with a quote for every cell. */
export const extractor = new Agent({
  id: 'extractor',
  name: 'EXTRACTOR',
  instructions: loadPrompt('extractor'),
  model: () => getModel('fast'),
})
