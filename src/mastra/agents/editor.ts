import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'

/** S8: smooths the wording of the rendered spec without changing facts. */
export const editor = new Agent({
  id: 'editor',
  name: 'Editor',
  instructions: loadPrompt('editor'),
  model: () => getModel('generator'),
})
