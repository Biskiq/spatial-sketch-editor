import { describe, expect, it } from 'vitest';
import { extractBoundaryCandidateFaces } from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import {
	type LayoutDocumentFields,
	type WallChainPlan,
	type WallFirstOpPlan,
} from '@portfolio/layout-core/wall';
import {
	identityReconciliation,
	singleBaseLayoutCases,
	singleBasePlannerRuns,
} from './__fixtures__/single-base-layout';

const corpus = singleBaseLayoutCases();
const CROSS_CLASS_WORK = new Set([
	'pairs:wall-wall:cross-class',
	'faces:base-class',
	'reconcile:base-class',
	'reconcile:base-class-carried',
]);

function readSingleBase<T>(read: () => T): T {
	const work = new Set<string>();
	const previous = setWorkObserver({
		span() {},
		count(name, amount) {
			if (amount > 0 && CROSS_CLASS_WORK.has(name)) work.add(name);
		},
	});
	try {
		const result = read();
		expect([...work]).toEqual([]);
		return result;
	} finally {
		setWorkObserver(previous);
	}
}

function withUniformBase(
	document: LayoutDocumentFields,
	baseOffset: number,
): LayoutDocumentFields {
	return { ...document, walls: document.walls.map((wall) => ({ ...wall, baseOffset })) };
}

function withoutWallBase(document: LayoutDocumentFields): LayoutDocumentFields {
	return {
		...document,
		walls: document.walls.map(({ baseOffset: _authoredBase, ...wall }) => wall),
	};
}

function withoutReconciledWallBase(result: ReturnType<typeof identityReconciliation>): unknown {
	if ('rejection' in result) return result;
	return { ...result, document: withoutWallBase(result.document) };
}

function planWithoutExplicitZero(result: WallFirstOpPlan | WallChainPlan): unknown {
	if (result.kind === 'rejected') return result;
	const withoutExplicitZero = (document: LayoutDocumentFields): LayoutDocumentFields => ({
		...document,
		walls: document.walls.map((wall) => {
			if (wall.baseOffset !== 0) return wall;
			const { baseOffset: _zero, ...source } = wall;
			return source;
		}),
	});
	const document = withoutExplicitZero(result.document);
	if (!('acceptance' in result)) return { ...result, document };
	// Compare accepted bytes with only authored zero fields removed. The corpus
	// also includes malformed baselines whose planner result is evidence only.
	const acceptedDocument = JSON.parse(result.acceptance.documentJson) as LayoutDocumentFields;
	return {
		...result,
		document,
		acceptance: {
			...result.acceptance,
			documentJson: JSON.stringify(withoutExplicitZero(acceptedDocument)),
		},
	};
}

describe('Single-base Layout topology', () => {
	for (const { id, document } of corpus) {
		it(`${id}: an implicit, explicit-zero or raised base has the same topology and Room lineage`, () => {
			const read = (source: LayoutDocumentFields) =>
				readSingleBase(() => ({
					topology: validateWallFirstTopology(source),
					faces: extractBoundaryCandidateFaces(source),
					reconciliation: withoutReconciledWallBase(identityReconciliation(source)),
				}));
			const implicit = read(document);
			for (const base of [0, 1.25]) {
				expect(read(withUniformBase(document, base))).toStrictEqual(implicit);
			}
		});

		// The scale fixtures plan every Delete twice; CI runners take ~6 s on scale-medium.
		it(`${id}: Wall Chain and Delete preserve outcomes for implicit and explicit zero`, { timeout: 60_000 }, () => {
			const implicit = readSingleBase(() => singleBasePlannerRuns(document));
			const explicit = readSingleBase(() => singleBasePlannerRuns(withUniformBase(document, 0), 0));
			expect(explicit.deletions.map(planWithoutExplicitZero)).toStrictEqual(
				implicit.deletions.map(planWithoutExplicitZero),
			);
			if (implicit.chain !== undefined) {
				expect(explicit.chain).toBeDefined();
				expect(planWithoutExplicitZero(explicit.chain!)).toStrictEqual(
					planWithoutExplicitZero(implicit.chain),
				);
			}
		});
	}
});
