import type { WallFirstLayoutValidationResult } from '../wall/codec/schema';
import { validateWallFirstLayoutDocument } from '../wall/codec/document';
import { validateWallFirstTopology } from '../topology/wall-first';
import type { LayoutDocumentIssue } from '../plan/issue';
import { projectLevel } from './projection';

/**
 * The one Layout **document gate** (§4.1).
 *
 * Steps 1–5 and 7 are the codec's structural read (`validateWallFirstLayoutDocument`:
 * shape, Levels, document-scoped identity, references, derivation and G5 over
 * world bands). Step 6 runs today's topology gate on each Level's projection.
 * Each pass runs only when the earlier ones passed, so a refusal names its first
 * cause.
 *
 * This is the function the codec's writer, project-model's `validateLayoutPayload`
 * and editor acceptance call. It is deliberately not called by a Level planner
 * until its final candidate, and it never projects for identity: the ledger is
 * document-scoped (R1).
 */
export function validateLayoutDocument(input: unknown): WallFirstLayoutValidationResult {
	const structural = validateWallFirstLayoutDocument(input);
	if (!structural.success) return structural;
	const document = structural.document;
	for (const [index, level] of document.levels.entries()) {
		const projection = projectLevel(document, level.id);
		const projected = validateWallFirstLayoutDocument(projection);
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
	return structural;
}
