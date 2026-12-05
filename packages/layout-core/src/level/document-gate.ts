import type { WallFirstLayoutValidationResult } from '../wall/codec/schema';
import { validateWallFirstLayoutStructure } from '../wall/codec/document';
import { invalidJsonMessage } from '../wall/codec/readers';
import { validateWallFirstTopology } from '../topology/wall-first';
import { regionGeometryIssues, voidConsumptionIssues } from '../room/region-validation';
import { compiledLayoutVoids } from '../geometry/voids';
import type { LayoutDocumentIssue } from '../plan/issue';
import { projectLevel } from './projection';

/**
 * The one Layout **document gate** (§4.1).
 *
 * Steps 1–5 are the codec's structural read (shape, Levels, document-scoped
 * identity, references and derivation). Step 6 runs today's topology gate on
 * each Level's projection. Step 7 runs G5 over world bands after every Level's
 * topology has passed. Each pass runs only when the earlier ones passed, so a
 * refusal names its first cause.
 *
 * This is the function the codec's writer, project-model's `validateLayoutPayload`
 * and editor acceptance call. It is deliberately not called by a Level planner
 * until its final candidate, and it never projects for identity: the ledger is
 * document-scoped (R1).
 */
export function validateLayoutDocument(input: unknown): WallFirstLayoutValidationResult {
	const structural = validateWallFirstLayoutStructure(input);
	if (!structural.success) return structural;
	const document = structural.document;
	for (const [index, level] of document.levels.entries()) {
		const projection = projectLevel(document, level.id);
		// A one-Level projection is the parsed document itself: the structural
		// read above already admitted exactly those records, so the hot
		// acceptance path does not parse them a second time.
		const projected =
			projection === (document as unknown)
				? structural
				: validateWallFirstLayoutStructure(projection);
		if (!projected.success) {
			const issues: LayoutDocumentIssue[] = projected.issues.map((issue) => ({
				path: `$.levels[${index}].projection${issue.path.slice(1)}`,
				code: issue.code,
				message: `Level '${level.id}': ${issue.message}`,
			}));
			return { success: false, issues };
		}
		const topology = validateWallFirstTopology(projection);
		if (topology) {
			return {
				success: false,
				issues: [
					{
						path: `$.levels[${index}].${topology.path}`,
						code: topology.code,
						message: `Level '${level.id}': ${topology.message}`,
					},
				],
			};
		}
	}
	// Step 7 — physical G5. It runs after every Level's topology so the full gate
	// reports the plan's first cause, not a physical side effect of a topology
	// failure. Standalone structural readers still run G5 themselves.
	const levelElevationById = new Map(
		document.levels.map((level) => [level.id, level.elevation] as const),
	);
	const levelElevationOf = (levelId: string) => levelElevationById.get(levelId) ?? 0;
	const compiledVoids = compiledLayoutVoids(document);
	const physical = [
		...regionGeometryIssues(document.regions, levelElevationOf, compiledVoids),
		// A void may not remove a carrier whole. This is the same canonical
		// material G5 compares, evaluated with the opening's explicit cuts.
		...voidConsumptionIssues(document.voids, document.regions, levelElevationOf),
	];
	if (physical.length > 0) return { success: false, issues: physical };
	return structural;
}

/**
 * The public JSON reader uses the same full gate as stored writes and payload
 * reads. A syntax error is the only failure this wrapper adds; a valid JSON
 * document that cannot be admitted is refused by `validateLayoutDocument`.
 */
export function parseWallFirstLayoutDocumentJson(json: string): WallFirstLayoutValidationResult {
	try {
		return validateLayoutDocument(JSON.parse(json) as unknown);
	} catch (error) {
		return {
			success: false,
			issues: [
				{
					path: '$',
					code: 'invalid_json',
					message: invalidJsonMessage(error, json),
				},
			],
		};
	}
}
