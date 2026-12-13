import { checkDesign, designIssueScope, hasDesign, type DesignState } from './design-checks'
import { checkPlan } from './plan'

/**
 * The design (S6) and plan (S7) checks of a spec as it stands. Run by those stages and again after
 * every user change, so that taking away a design or a task shows at once.
 */
export function structureFindings(state: DesignState, options: { design?: boolean } = {}) {
  return [...(options.design !== false && hasDesign(state.cards) ? checkDesign(state) : []), ...(state.cards.some((c) => c.type === 'task') ? checkPlan(state) : [])]
}

export const structureIssueScope = designIssueScope
