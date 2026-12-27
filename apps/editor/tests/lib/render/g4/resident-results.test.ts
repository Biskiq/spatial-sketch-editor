/** G4 · a source traced in prefixes adds up to the source traced at once. */
import { describe, expect, it } from 'vitest';
import { jointMomentOfLeaves } from '$lib/render/g4/joint-moments';
import {
	mergeResidentFields,
	type ResidentSourceField,
	withResidentSources,
} from '$lib/render/g4/resident-results';

const DOMAINS = ['floor', 'wall', 'floor'];
const REPLICATES = 4;

/** What roots `from`..`to` of every replicate leave, worked out root by root. */
function fieldOf(from: number, to: number): ResidentSourceField {
	const per = to - from;
	const sums = new Float64Array(REPLICATES * DOMAINS.length * 3);
	const stats = Array.from({ length: REPLICATES }, () => ({
		positiveRoots: 0,
		absoluteTotal: 0,
		maxAbsolute: 0,
	}));
	const ledger = {
		launchPower: 0,
		diffuseTerminatedPower: 0,
		absorbedPower: 0,
		escapedPower: 0,
		interceptedPower: 0,
		omittedMassBound: 0,
		rouletteResidual: 0,
		sensorPower: 0,
		queries: 0,
		coincident: 0,
		rouletteKills: 0,
		deposits: 0,
		truncated: 0,
		missed: 0,
	};
	const labels = new Set<string>();
	for (let r = 0; r < REPLICATES; r++)
		for (let root = from; root < to; root++) {
			const leaf = (root * 7 + r) % DOMAINS.length;
			// Eighths add up exactly, so the two ways may be compared bit for bit.
			const light = ((root * 13 + r * 5) % 11) / 8;
			for (let c = 0; c < 3; c++)
				sums[(r * DOMAINS.length + leaf) * 3 + c]! += c === 1 ? -light : light * (c + 1);
			for (const [i, key] of (Object.keys(ledger) as (keyof typeof ledger)[]).entries())
				ledger[key] += (root + i) % 5;
			labels.add(root < 8 ? 'early' : 'late');
			if (light > 0) {
				stats[r]!.positiveRoots++;
				stats[r]!.absoluteTotal += light;
				stats[r]!.maxAbsolute = Math.max(stats[r]!.maxAbsolute, light);
			}
		}
	return {
		sourceId: 'sun',
		replicateSums: { roots: new Array<number>(REPLICATES).fill(per), dimension: 3, sums },
		meanExtensive: new Float64Array(DOMAINS.length * 3),
		domainMoments: new Map(),
		jointMoment: { flux: [0, 0, 0], covariance: null },
		ledger: { ...ledger, labels: [...labels] },
		casterStats: new Map([[from < 8 ? 'pane' : 'orb', stats]]),
		aimedStats: new Map([['orb', stats]]),
		undecidedCount: per,
		totalRoots: per * REPLICATES,
		elapsedMs: per,
	};
}
const nothing = (): ResidentSourceField => {
	const { ledger, ...empty } = fieldOf(0, 0);
	return { ...empty, casterStats: new Map(), aimedStats: new Map(), ledger };
};

describe('the prefixes of a resident source', () => {
	it('leave what one run over all of them leaves', () => {
		// Adding nothing works out the means and moments of a run.
		const whole = mergeResidentFields(fieldOf(0, 24), nothing(), DOMAINS);
		const parts = [fieldOf(0, 5), fieldOf(5, 16), fieldOf(16, 24)].reduce((a, b) =>
			mergeResidentFields(a, b, DOMAINS),
		);
		const { casterStats: _whole, ...expected } = whole;
		const { casterStats, ...merged } = parts;
		expect(merged).toEqual(expected);
		expect([...casterStats.keys()].sort()).toEqual(['orb', 'pane']);
		expect(merged.ledger.labels).toEqual(['early', 'late']);
		expect(merged.ledger.omittedMassBound).toBeGreaterThan(0);
	});

	it('spread over replicates, not over prefixes', () => {
		const { domainMoments, meanExtensive, replicateSums } = mergeResidentFields(
			fieldOf(0, 5),
			fieldOf(5, 24),
			DOMAINS,
		);
		const wall = Array.from(
			{ length: REPLICATES },
			(_, r) => replicateSums.sums[(r * DOMAINS.length + 1) * 3]! / 24,
		);
		const mean = wall.reduce((sum, value) => sum + value, 0) / REPLICATES;
		const spread = wall.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (REPLICATES * 3);
		expect(domainMoments.get('wall')!.flux[0]).toBeCloseTo(mean, 12);
		expect(domainMoments.get('wall')!.covariance![0]![0]).toBeCloseTo(spread, 12);
		expect(meanExtensive[3]).toBeCloseTo(mean, 12);
	});

	it.each([
		['swap light', [0, 1], 0],
		['are bright and dark together', [0, 0], 2 / Math.sqrt(28)],
	] as const)('have the joint spread of domains that %s', (_, first, expected) => {
		// Eight replicates of one root: in turn `first`, and one less it.
		const sums = new Float64Array(8 * 2 * 3);
		for (let r = 0; r < 8; r++)
			for (const [leaf, value] of first.entries())
				for (let c = 0; c < 3; c++) sums[(r * 2 + leaf) * 3 + c] = r % 2 === 0 ? value : 1 - value;
		const of = (values: Float64Array, count: number): ResidentSourceField => ({
			...nothing(),
			replicateSums: { roots: new Array<number>(8).fill(count), dimension: 3, sums: values },
		});
		const { domainMoments, jointMoment } = mergeResidentFields(
			of(sums, 1),
			of(new Float64Array(sums.length), 0),
			['floor', 'wall'],
		);
		expect(Math.sqrt(jointMoment.covariance![0]![0]!)).toBeCloseTo(expected, 12);
		// Added domain by domain both would be 0.267, whatever the domains have to do with one another.
		const apart = [...domainMoments.values()].reduce((v, m) => v + m.covariance![0]![0]!, 0);
		expect(Math.sqrt(apart)).toBeCloseTo(Math.sqrt(2 / 28), 12);
		expect(jointMomentOfLeaves({ roots: new Array(8).fill(1), dimension: 3, sums })).toEqual(
			jointMoment,
		);
		expect(jointMoment.flux[0]).toBeCloseTo(1, 12);
	});

	it('are refused when they are of different things', () => {
		expect(() =>
			mergeResidentFields(fieldOf(0, 5), { ...fieldOf(5, 9), sourceId: 'moon' }, DOMAINS),
		).toThrow('resident-prefixes-disagree');
		expect(() => mergeResidentFields(fieldOf(0, 5), fieldOf(5, 9), ['floor'])).toThrow();
	});
});

describe('a field of which the GPU keeps some sources', () => {
	const stored = {
		contract: 'g4-raw-receiver-field/v1',
		generation: 3,
		status: 'measured',
		basisKey: 'basis',
		dimension: 3,
		channelSignedness: [true, true, true],
		channelUnits: ['W', 'W', 'W'],
		sources: { moon: { sourceId: 'moon', baseGain: 1, roots: 64, misses: 2 } },
		cells: {},
		omittedMassBound: 0.5,
	} as const;
	const withLedger = (truncated: number, omittedMassBound: number) => {
		const field = fieldOf(0, 5);
		return { ...field, ledger: { ...field.ledger, truncated, omittedMassBound, missed: 7 } };
	};

	it('has the sources of both, and is provisional when a root of either was cut short', () => {
		const whole = withResidentSources(stored, new Map([['sun', withLedger(0, 0)]]), { sun: 1 });
		expect(whole.sources).toEqual({
			...stored.sources,
			sun: { sourceId: 'sun', baseGain: 1, roots: 20, misses: 7 },
		});
		expect(whole.status).toBe('measured');
		const cut = withResidentSources(stored, new Map([['sun', withLedger(1, 0.25)]]), { sun: 1 });
		expect(cut.status).toBe('provisional');
		expect(cut.omittedMassBound).toBe(0.75);
		expect(withResidentSources(stored, new Map(), {})).toBe(stored);
	});
});
