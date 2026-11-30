/**
 * P23B.11 S2 — the reference freeze, asserted against today's code.
 *
 * The plan's reference-first rule: no oracle may require code that does not exist
 * yet, so the whole-document behaviour the later differential compares against is
 * frozen FIRST, tests only, and this file is the half that keeps it honest. Every
 * OR-1 case runs the REAL planner and then the pass that consumes it; the row is
 * compared with `p23b11-correspondence-reference.ts` as a whole, and the property
 * rows below state the things S3's differential will read out of it — so the
 * freeze is not merely a blob that happens to match.
 *
 * WHY THE PROPERTY ROWS EXIST BESIDE THE EQUALITY. The equality alone would still
 * pass if the case table silently lost a case or grew a degenerate one. The
 * properties name what each part of the table is for (island share, connected
 * same-group, the 2→1 merge, the D-12 denials, the OR-6 baseline, ordering,
 * determinism), so erosion of the case set fails here rather than weakening S3.
 *
 * The freeze is green on landing because it asserts TODAY'S code, unoptimized.
 * It must stay green after S3: the differential asserts the same rows against the
 * short-circuited path, and this file asserts them against the reference path.
 */
import { describe, expect, it } from 'vitest';

import {
	analyzeCorrespondenceCase,
	frozenCaseRows,
	freezeAnalysis,
	P23B11_CORRESPONDENCE_CASES,
	type P23B11FrozenCase
} from './p23b11-correspondence-cases';
import { P23B11_OR1_REFERENCE } from './p23b11-correspondence-reference';
import {
	P23B11_PRODUCTION_CARRY_IDS,
	P23B11_PRODUCTION_CARRY_REFERENCE,
	productionCarryRow
} from './p23b11-production-carry';
import { captureFor } from './__fixtures__/layout-id-capture';

/** Every case, analysed and reduced once for the whole file. */
const liveRows: P23B11FrozenCase[] = frozenCaseRows();
const frozenById = new Map(P23B11_OR1_REFERENCE.map((row) => [row.id, row]));

/**
 * The production-carry analysis, computed once per case. The mandatory all-row
 * property and the four-row freeze read the same analysis in the same
 * configuration; rebuilding it in the second property re-analysed rows the
 * first had already produced.
 */
const productionCarryById = new Map<
	string,
	ReturnType<typeof analyzeCorrespondenceCase>
>();
function productionCarryAnalysisFor(
	entry: (typeof P23B11_CORRESPONDENCE_CASES)[number]
): ReturnType<typeof analyzeCorrespondenceCase> {
	let analysis = productionCarryById.get(entry.id);
	if (analysis === undefined) {
		analysis = analyzeCorrespondenceCase(
			entry,
			captureFor(`p23b11-${entry.id}`),
			'production-carry'
		);
		productionCarryById.set(entry.id, analysis);
	}
	return analysis;
}

/** The OR-1 letters a case's `covers` field names. */
function coveredRows(row: P23B11FrozenCase): string[] {
	return [...row.covers.matchAll(/OR-1\(([a-h])\)/g)].map((match) => match[1]!);
}

function rowById(id: string): P23B11FrozenCase {
	const row = liveRows.find((candidate) => candidate.id === id);
	if (!row) throw new Error(`missing case '${id}'`);
	return row;
}

describe('P23B.11 S2 — the frozen OR-1 reference', () => {
	it('covers OR-1 (a)–(h), and every case exactly once, in table order', () => {
		expect(P23B11_OR1_REFERENCE.map((row) => row.id)).toEqual(
			P23B11_CORRESPONDENCE_CASES.map((entry) => entry.id)
		);
		expect(new Set(P23B11_OR1_REFERENCE.map((row) => row.id)).size).toBe(
			P23B11_OR1_REFERENCE.length
		);
		const covered = new Set(P23B11_OR1_REFERENCE.flatMap((row) => coveredRows(row)));
		expect([...covered].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
		// The CONNECTED case is MANDATORY at S3, so it must be in the freeze itself.
		expect(P23B11_OR1_REFERENCE.map((row) => row.covers).join(' ')).toContain('OR-1(h)');
	});

	for (const [index, entry] of P23B11_CORRESPONDENCE_CASES.entries()) {
		it(
			`${entry.id} (${entry.covers}) reproduces its frozen row`,
			{ timeout: 120000 },
			() => {
				// The single equality the differential also uses: the live analysis,
				// reduced by the shared `freezeAnalysis`, against the frozen literal.
				expect(liveRows[index]).toEqual(frozenById.get(entry.id));
			}
		);
	}
});

describe('P23B.11 S2 — the properties the S3 differential reads', () => {
	it('the rebuilt pass IS the planner’s own pass wherever a planner ran one', () => {
		// Rows without a planner pass: the direct row, the operation-only precision
		// row, and rows whose operation was refused before the pass (no planner
		// reconciliation to compare with).
		//
		// T1.P02.S01 format 6 finding: the mirrored D-12 row is now expressed as
		// Wall deletion (the authored role it used is gone). A deletion also prunes
		// orphaned Junctions, which the correspondence-only rebuilt pass does not
		// model, so that one row honestly records `fidelity: false`. The property
		// still forbids an UNEXPLAINED mismatch: every other planned row must
		// reproduce the planner's document, and the exception is named here.
		// SP1c changes the PLANNER's default from retire to carry. These four rows
		// plan a deletion or role change through the production planner, then rebuild
		// the pass on the reference's explicit pre-SP1c retirement contract. The row
		// records the operation's new carried document and `fidelity: false`; the
		// reconciliation half still pins the old contract, so the exception cannot
		// hide a change in the rebuilt correspondence itself.
		const CARRY_EXCEPTIONS = new Set([
			'd-connected-outer-wall-retire',
			'd-straight-12-outer-wall-retire',
			'f-d12-exact-coincidence-role-change',
			'f-d12-full-containment-role-change'
		]);
		const DELETION_EXCEPTION = 'f-d12-full-containment-mirror-role-change';
		// The four rows whose case runs no planner pass, pinned BY NAME: `null`
		// removes a row from `planned`, so an unnamed null would be a way to widen
		// the exemption above silently. A fifth null fails here. The fourth is the
		// A2 finding: the join gate refuses the grid's 90° corner before the pass
		// (`p23b11-correspondence-reference.ts` records the move).
		expect(liveRows.filter((row) => row.fidelity === null).map((row) => row.id)).toEqual([
			'e-exact-coincidence-collinear-chain',
			'f-d12-whole-boundary-replacement',
			'h-connected-shared-run-junction-move',
			'h-connected-corner-dissolve'
		]);
		const planned = liveRows.filter((row) => row.fidelity !== null);
		expect(planned).toHaveLength(20);
		for (const row of planned) {
			if (row.id === DELETION_EXCEPTION || CARRY_EXCEPTIONS.has(row.id)) {
				expect(row.fidelity, `${row.id} records a named fidelity exception`).toBe(false);
				continue;
			}
			expect(row.fidelity, `${row.id} must reproduce the planner’s document`).toBe(true);
		}
	});

	it('the production default-carry rebuild reproduces the planner for every planned row', { timeout: 120000 }, () => {
		// SP1c changed the planner's default from retire to carry. The historical
		// reference above still rebuilds retirement on purpose; this property is the
		// equivalent required coverage for the operation creators actually run. It
		// must hold for EVERY planned row, not only the four historical exceptions.
		const planned = P23B11_CORRESPONDENCE_CASES.filter((entry) => {
			const row = frozenById.get(entry.id);
			return row !== undefined && row.fidelity !== null;
		});
		expect(planned.length).toBe(20);
		// The mirrored D-12 row is the pre-existing deletion-pruning exception (its
		// rebuilt candidate does not carry the deleted Wall's opening removals), not
		// a carry mismatch: SP1c must not widen that exception or hide behind it.
		const DELETION_EXCEPTION = 'f-d12-full-containment-mirror-role-change';
		for (const entry of planned) {
			const analysis = productionCarryAnalysisFor(entry);
			expect(analysis.fidelity, `${entry.id} production-carry fidelity`).toBe(
				entry.id === DELETION_EXCEPTION ? false : true
			);
		}
	});

	it('freezes the production-carry rebuild for the four historical retirement rows', { timeout: 120000 }, () => {
		// The historical rows intentionally model pre-SP1c retirement. These four
		// are the only planned rows where the two contracts diverge, so their
		// production-carry outcome is frozen too: preserving history must not leave
		// the new production path unproven.
		expect(P23B11_PRODUCTION_CARRY_REFERENCE.map((row) => row.id)).toEqual([
			...P23B11_PRODUCTION_CARRY_IDS
		]);
		const rows = P23B11_PRODUCTION_CARRY_IDS.map((id) => {
			const entry = P23B11_CORRESPONDENCE_CASES.find((candidate) => candidate.id === id);
			if (entry === undefined) throw new Error(`missing case '${id}'`);
			return productionCarryRow(productionCarryAnalysisFor(entry));
		});
		expect(rows).toEqual(P23B11_PRODUCTION_CARRY_REFERENCE);
	});

	it('today evaluates BOTH predicates for EVERY pair (OR-6 baseline)', () => {
		for (const row of liveRows) {
			expect(row.counts.insideEvaluations, row.id).toBe(row.counts.pairs);
			expect(row.counts.overlapEvaluations, row.id).toBe(row.counts.pairs);
			expect(row.counts.pairs, row.id).toBe(row.counts.faces * row.counts.predecessors);
			expect(
				row.counts.sameGroupPairs + row.counts.crossGroupPairs + row.counts.undefinedPairs,
				row.id
			).toBe(row.counts.pairs);
		}
	});

	it('the committed fixtures are islands while the CONNECTED case is one group', () => {
		// The diagnosis's island shape: on the size-40 fixtures almost every pair
		// crosses groups, which is why a group check alone removes most of the work.
		for (const row of liveRows.filter((candidate) => /^[ab]-/.test(candidate.id))) {
			const share = row.counts.crossGroupPairs / row.counts.pairs;
			expect(share, `${row.id} is an island fixture`).toBeGreaterThanOrEqual(0.9);
		}
		// The connected case: nothing crosses a group, so the group check skips
		// nothing and the same-group rows carry the whole cost.
		for (const row of liveRows.filter(
			(candidate) => candidate.covers.includes('OR-1(h)') && candidate.counts.pairs > 0
		)) {
			expect(row.counts.crossGroupPairs, row.id).toBe(0);
			expect(row.counts.sameGroupPairs, row.id).toBe(row.counts.pairs);
		}
	});

	it('the recorded 2→1 merge is one component with two predecessors and a retirement', () => {
		const row = rowById('d-connected-shared-wall-merge');
		expect(row.operation.verdict).toBe('success');
		const merged = row.components.filter((component) => component.predecessorRoomIds.length === 2);
		expect(merged).toHaveLength(1);
		expect(merged[0]!.candidateFaceKeys).toHaveLength(1);
		expect(merged[0]!.predecessorRoomIds).toEqual(['grid:room-0-0', 'grid:room-1-0']);
		expect(row.reconciliation.kind).toBe('ok');
		if (row.reconciliation.kind !== 'ok') return;
		const survivor = row.reconciliation.lineage.find((record) => record.kind === 'merge-survivor');
		expect(survivor).toBeDefined();
		// The retirement is the merge's OTHER predecessor, never the survivor.
		expect(row.reconciliation.retiredRoomIds).toEqual(['grid:room-0-0']);
		expect(row.reconciliation.retiredRoomIds).not.toContain(survivor!.roomId);
	});

	it('the D-12 hazard rows never union the coincident pair, and the unrelated Room survives', () => {
		const hazardRows = liveRows.filter((row) => row.id.startsWith('f-d12-') && row.id.endsWith('role-change'));
		expect(hazardRows).toHaveLength(4);
		for (const row of hazardRows) {
			for (const component of row.components) {
				expect(
					component.predecessorRoomIds.includes('room-c') &&
						component.predecessorRoomIds.includes('room-k'),
					`${row.id}: the coincident pair must never share a component`
				).toBe(false);
			}
			expect(row.reconciliation.kind, row.id).toBe('ok');
			const reconciliation = row.reconciliation;
			if (reconciliation.kind !== 'ok') continue;
			// Exactly one of the two coincident Rooms retires; the other keeps its
			// identity (id AND name) and nothing merges into it.
			expect(reconciliation.retiredRoomIds, row.id).toHaveLength(1);
			const survivingIds = reconciliation.rooms.map((room) => room.id);
			const survivor = ['room-c', 'room-k'].find(
				(id) => !reconciliation.retiredRoomIds.includes(id)
			);
			expect(survivingIds, row.id).toContain(survivor!);
			expect(
				reconciliation.lineage.some((record) => record.kind === 'merge-survivor'),
				row.id
			).toBe(false);
		}
	});

	it('the one-sided denial rows carry exactly the undefined sides D-12 denies on', () => {
		// `planRemoveRoom` on the coincident pair: the operated Room’s whole ring is
		// gone, so its ONE surviving face pair is the exactly-one-resolves branch.
		const removal = rowById('d-d12-remove-room-retire');
		expect(removal.counts).toMatchObject({
			pairs: 2,
			sameGroupPairs: 1,
			crossGroupPairs: 0,
			undefinedPairs: 1
		});
		// The whole-boundary replacement: the identity-less predecessor contributes
		// an undefined side on both of its pairs, and forms no component at all.
		const replacement = rowById('f-d12-whole-boundary-replacement');
		expect(replacement.counts.undefinedPairs).toBe(2);
		expect(replacement.components.flatMap((component) => component.predecessorRoomIds)).toEqual([
			'room-k'
		]);
		expect(replacement.reconciliation.kind).toBe('ok');
		if (replacement.reconciliation.kind === 'ok') {
			// The unrelated Room is preserved and NO merge happened; the identity-less
			// predecessor retires while its enclosure is born under a fresh identity.
			expect(replacement.reconciliation.retiredRoomIds).toEqual(['room-c']);
			expect(replacement.reconciliation.lineage.map((record) => record.kind)).toEqual([
				'created',
				'preserved'
			]);
		}
	});

	it('component and face-key ordering is the deterministic production order', () => {
		for (const row of liveRows) {
			for (const component of row.components) {
				expect(component.candidateFaceKeys, row.id).toEqual(
					[...component.candidateFaceKeys].sort()
				);
			}
			const smallestKeys = row.components.map((component) => component.candidateFaceKeys[0]!);
			expect(smallestKeys, row.id).toEqual([...smallestKeys].sort());
			// Every extracted face is claimed by exactly one component — including the
			// two faces a 1→2 split component legitimately holds.
			expect(new Set(row.faceKeys).size, row.id).toBe(row.faceKeys.length);
			expect(
				row.components.flatMap((component) => component.candidateFaceKeys).sort(),
				row.id
			).toEqual([...row.faceKeys].sort());
		}
	});

	it('a refused case is frozen with its code and runs no pass', () => {
		const refused = liveRows.filter((row) => row.operation.verdict === 'rejected');
		expect(refused.length).toBeGreaterThanOrEqual(1);
		for (const row of refused) {
			if (row.operation.verdict !== 'rejected') continue;
			expect(row.operation.code, row.id).toMatch(/^[a-z_]+$/);
			expect(row.counts.pairs, row.id).toBe(0);
			expect(row.reconciliation.kind, row.id).toBe('not-run');
		}
		// The D-12 refusal contract: a chain landing exactly along an authored wall
		// is still refused for the same reason.
		expect(rowById('e-exact-coincidence-collinear-chain').operation).toEqual({
			verdict: 'rejected',
			code: 'collinear_overlap'
		});
	});

	it('re-analysing the cheap rows is byte-identical (the pass is deterministic)', () => {
		// The size-40 rows are excluded here only because re-running them doubles
		// this file's cost for no additional signal: every row travels the same
		// code path, and the four expensive ones are already compared once above.
		const cheap = P23B11_CORRESPONDENCE_CASES.filter(
			(entry) => (frozenById.get(entry.id)?.counts.pairs ?? 0) <= 20
		);
		expect(cheap.length).toBeGreaterThanOrEqual(15);
		expect(frozenCaseRows(cheap)).toEqual(cheap.map((entry) => frozenById.get(entry.id)));
	});

	it('the analysis the freeze quantizes is the analysis the differential calls', () => {
		// One quantization, two consumers: `freezeAnalysis(analyzeCorrespondenceCase())`
		// is exactly what produced the reference file, so a differential row and a
		// frozen row can never be compared on two different projections.
		const sample = P23B11_CORRESPONDENCE_CASES.find(
			(entry) => entry.id === 'd-connected-shared-wall-merge'
		)!;
		expect(freezeAnalysis(analyzeCorrespondenceCase(sample))).toEqual(
			frozenById.get('d-connected-shared-wall-merge')
		);
	});
});

/**
 * What a case row may NOT change when only the captured nonce changes: every
 * count, every set (order excluded where identity ordering can move it), the
 * operation verdict, the reconciliation kind and its Room facts. Identity-bearing
 * strings are deliberately excluded — that is exactly what the nonce owns.
 */
function nonceInvariantFingerprint(row: P23B11FrozenCase) {
	return {
		id: row.id,
		covers: row.covers,
		operation: {
			verdict: row.operation.verdict,
			code: row.operation.verdict === 'rejected' ? row.operation.code : null
		},
		fidelity: row.fidelity,
		counts: row.counts,
		componentCount: row.components.length,
		componentShape: row.components.map((component) => ({
			faceKeyCount: component.candidateFaceKeys.length,
			predecessors: [...component.predecessorRoomIds].sort()
		})),
		faceKeyCount: row.faceKeys.length,
		reconciliation:
			row.reconciliation.kind === 'ok'
				? {
						kind: 'ok',
						lineageKinds: row.reconciliation.lineage.map((record) => record.kind).sort(),
						retired: [...row.reconciliation.retiredRoomIds].sort(),
						roomCount: row.reconciliation.rooms.length
					}
				: { kind: row.reconciliation.kind }
	};
}

describe('P23B.11 S2 — nonce locality of the frozen row', () => {
	// The second full pass over the case table is a correctness sweep, not a latency check:
	// its duration depends on how many other files the lane is transforming at the same
	// time, so it carries the same explicit budget the frozen-row cases above do.
	it('another capture moves identity only: never a count, a relation or a verdict', { timeout: 120000 }, () => {
		// The §1 finding above claims the re-freeze moved ids, not behaviour. That
		// claim is checked here instead of asserted in prose: the same case table,
		// analysed under a DIFFERENT capture, must produce the same nonce-invariant
		// row. A behavioural change smuggled in with the ids fails this property.
		const plannerCases = P23B11_CORRESPONDENCE_CASES.filter((entry) => entry.kind !== 'direct');
		expect(plannerCases.length).toBeGreaterThanOrEqual(8);
		// The default-capture rows already exist as `liveRows`; only the alternate
		// capture needs a second analysis.
		const baseRows = plannerCases.map((entry) => rowById(entry.id));
		const altRows = frozenCaseRows(plannerCases, (entry) => `p23b11-alt-${entry.id}`);

		for (const [index, entry] of plannerCases.entries()) {
			expect(nonceInvariantFingerprint(altRows[index]!), entry.id).toEqual(
				nonceInvariantFingerprint(baseRows[index]!)
			);
		}

		// …and the identity-bearing content really does follow the nonce, so the
		// frozen digests/face keys moving with it is the expected consequence, not
		// a hidden behavioural change.
		const identityMoved = plannerCases.filter((entry, index) => {
			const base = baseRows[index]!;
			const alt = altRows[index]!;
			const facesMoved = JSON.stringify(base.faceKeys) !== JSON.stringify(alt.faceKeys);
			const digestMoved =
				base.reconciliation.kind === 'ok' &&
				alt.reconciliation.kind === 'ok' &&
				base.reconciliation.documentSha256 !== alt.reconciliation.documentSha256;
			return facesMoved || digestMoved;
		});
		expect(identityMoved.length).toBeGreaterThanOrEqual(6);
	});
});
