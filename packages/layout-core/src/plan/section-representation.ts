/**
 * `layout.section@1` — the measured analytic Section of one drawn cut.
 *
 * This barrel publishes the representation only. Internal face, clip and
 * visibility machinery stays in `plan/section/`; no editor, renderer, Svelte or
 * Three dependency is reachable from here.
 */
export {
	LAYOUT_SECTION_REPRESENTATION,
	SECTION_FRAGMENT_ROLES,
	SECTION_MEMBERSHIP_REASONS,
} from './section/types';
export type {
	SectionEvaluation,
	SectionEvaluationResult,
	SectionFragment,
	SectionFragmentGeometry,
	SectionFragmentRole,
	SectionMembershipReason,
	SectionParameters,
	SectionSourceContext,
	SectionSourceMembership,
	SectionStreams,
	SectionVec2,
} from './section/types';
export { evaluateLayoutSection } from './section/evaluate';
