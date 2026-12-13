import { Agent } from '@mastra/core/agent'
import { getModel } from '@/config/models'
import { loadPrompt } from '../prompts/load'
import { chatTools } from '../tools/chat-tools'

/** The chat beside every step: answers, proposes changes and drafts answers (planning/05-agents-tools-judges.md). */
export const assistant = new Agent({
  id: 'assistant',
  name: 'ASSISTANT',
  instructions: loadPrompt('assistant'),
  model: () => getModel('assistant'),
  tools: chatTools,
})
