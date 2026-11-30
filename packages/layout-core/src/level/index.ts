/**
 * Levels — the format-13 document seam.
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
