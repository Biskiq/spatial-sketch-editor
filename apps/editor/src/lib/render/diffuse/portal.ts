/**
 * D3 · Portal-guided sampling.
 *
 * An evaluated opening is a *sampling proposal*, never an emitter and never a
 * visibility answer. The proposal math lives in `portal-geometry.ts` (exact
 * clipped support and cell selection), `portal-table.ts` (measured first-crossing
 * histograms and table construction), `portal-guide.ts` (receiver scoring and
 * mixture sampling) and `portal-key.ts` (exact canonical identity). This entry
 * point keeps the public D3 API stable.
 */
export {
	MIN_COSINE_SHARE,
	PORTAL_BINS,
	PORTAL_DIRECTIONS,
	PORTAL_FLOOR,
	apertureKey,
	contentKey,
	guideKey,
	portalDirectionBin,
	tableKey,
} from './portal-key';
export {
	newPortalStats,
	type CrossingSources,
	type PortalCell,
	type PortalCrossing,
	type PortalEntry,
	type PortalHit,
	type PortalMode,
	type PortalProposal,
	type PortalResolution,
	type PortalSegment,
	type PortalStats,
	type PortalTable,
} from './portal-types';
export {
	cellIndex,
	cellsOf,
	finalizeEntry,
	portalCrossing,
	portalTop,
	sampleCell,
} from './portal-geometry';
export {
	buildPortalTable,
	collectCrossings,
	emptyTable,
} from './portal-table';
export { PortalGuide } from './portal-guide';
