/**
 * ML8: a per-Level planner runs on its captured working Level's projection.
 *
 * Every Layout planner reads `baseline.levels[0]` as its Level — the
 * single-Level working-set contract of `projectLevel`. On a stacked document
 * the intent's captured working Level selects that projection, the planner
 * runs unchanged, and the planned projection is spliced back; the stored
 * ledger and every other Level's records stay exactly as accepted. An intent
 * without a captured working Level is a whole-document operation and runs on
 * the stored document.
 */
import { readLayoutWorkingLevel } from '@portfolio/layout-core/plan';
import { consumePreparedCowCandidate } from '@portfolio/layout-core/world';
import type {
	PlannerOutcome,
	PlannerRequest,
	PreparedCandidate,
} from '@portfolio/project-model/f4';
import { replaceUnitData, type ProjectEnvelope } from '@portfolio/project-model/units';
import {
	layoutLevelWorkingSet,
	spliceLayoutWorkingSet,
} from '$lib/authoring/stage/layout-level-ownership';

type Prepare = (request: PlannerRequest<ProjectEnvelope>) => PlannerOutcome<ProjectEnvelope>;

const refused = (code: string, message: string): PlannerOutcome<ProjectEnvelope> => ({
	kind: 'rejected',
	code,
	message,
	diagnostics: [],
});

/** `carry` moves the planner's runtime metadata onto the spliced candidate. */
export function prepareOnCapturedLevel(
	request: PlannerRequest<ProjectEnvelope>,
	prepare: Prepare,
	carry: (from: object, to: object) => void,
): PlannerOutcome<ProjectEnvelope> {
	const accepted = request.snapshot.domain.source;
	const layout = accepted.units.layout.data;
	const levelId = readLayoutWorkingLevel(request.capturedInputs);
	if (levelId === null || layout.levels.length < 2) return prepare(request);
	if (!layout.levels.some((level) => level.id === levelId)) {
		return refused('stale-level', `The captured working level '${levelId}' is not in this Layout.`);
	}
	const workingSet = layoutLevelWorkingSet(layout, levelId);
	const source = replaceUnitData(accepted, 'layout', workingSet);
	const outcome = prepare({
		...request,
		snapshot: { ...request.snapshot, domain: { ...request.snapshot.domain, source } },
	});
	// A COW artifact recorded against the working set can never prove the stored
	// document's acceptance; release it rather than leave it to eviction.
	while (consumePreparedCowCandidate(request.intent.operationId, { baseline: workingSet })) {
		/* release */
	}
	if (outcome.kind !== 'prepared') return outcome;
	let spliced: ReturnType<typeof spliceLayoutWorkingSet>;
	try {
		spliced = spliceLayoutWorkingSet(layout, levelId, outcome.candidate.source.units.layout.data);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : 'The planned Level does not splice into the Layout.';
		return refused('invalid-candidate', message);
	}
	const candidate: PreparedCandidate<ProjectEnvelope> = {
		...outcome.candidate,
		source: replaceUnitData(outcome.candidate.source, 'layout', spliced),
	};
	carry(outcome.candidate, candidate);
	return { kind: 'prepared', candidate };
}
