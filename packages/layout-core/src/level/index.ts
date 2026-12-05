/**
 * Levels — the multi-Level format-15 document seam.
 *
 * `projectLevel` / `spliceLevel` / `runLevelPlanner` are the only bridge between
 * a stored `LayoutDocument` and a single-Level working set; `validateLayoutDocument`
 * is the one document gate. Levels are ordered datums, not containers, so these
 * functions never change a record's authored geometry.
 */
export { validateLayoutDocument } from './document-gate';
export {
	createLayoutDocumentGateSession,
	type LayoutDocumentGateSession,
	type LayoutDocumentGateStats,
} from './document-gate-session';
export {
	firstLevel,
	levelIndexOf,
	levelOf,
	levelWallIds,
	projectLevel,
	runLevelPlanner,
	spliceLevel,
} from './projection';
export {
	formatLevelElevation,
	levelContents,
	levelStoreyHeight,
	nextLevelName,
	planCreateLevel,
	planRemoveLevel,
	planSetLevel,
	planSetLevelElevation,
	type LevelContents,
	type LevelPlan,
	type LevelPlanExtras,
	type LevelPlanRejection,
	type LevelPlanRejectionCode,
} from './planners';
export {
	FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS,
	FLOOR_ABOVE_LEVEL_REUSE_METERS,
	overheadRegionsOverRoom,
	planAddFloorAbove,
	roomOuterEnvelope,
	type OverheadOverRoomChoice,
} from './add-floor-above';
