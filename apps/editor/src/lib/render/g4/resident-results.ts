/** G4 · what the prefixes of one source's resident photons add up to. */
import type { RawReceiverField } from './receiver-reconstruction';
import type { ResidentPhotonSourceResult } from './solve-help';
import type { Ws6SparseReplicateSums } from './ws6-terminal-checks';

/**
 * What a session keeps of a source. The light of its glossy receivers goes to the U collector as
 * every prefix lands, which adds it up itself, so it is not held twice.
 */
export type ResidentSourceField = Omit<
	ResidentPhotonSourceResult,
	'uMoments' | 'undecidedDeposits'
>;

type Stats = ReadonlyMap<string, readonly Ws6SparseReplicateSums[]>;

/** Bytes of the arrays of a field; those of its sum with a later prefix are as many. */
export const residentFieldBytes = (field: ResidentSourceField): number =>
	field.replicateSums.sums.byteLength + field.meanExtensive.byteLength;

export function residentFieldOf(result: ResidentPhotonSourceResult): ResidentSourceField {
	const { uMoments: _u, undecidedDeposits: _deposits, ...field } = result;
	return field;
}

function addedStats(a: Stats, b: Stats, replicates: number): Stats {
	const out = new Map<string, { -readonly [K in keyof Ws6SparseReplicateSums]: number }[]>();
	for (const stats of [a, b])
		for (const [path, list] of stats) {
			let sums = out.get(path);
			if (!sums) {
				sums = Array.from({ length: replicates }, () => ({
					positiveRoots: 0,
					absoluteTotal: 0,
					maxAbsolute: 0,
				}));
				out.set(path, sums);
			}
			for (const [r, sum] of sums.entries()) {
				const more = list[r];
				if (!more) continue;
				sum.positiveRoots += more.positiveRoots;
				sum.absoluteTotal += more.absoluteTotal;
				sum.maxAbsolute = Math.max(sum.maxAbsolute, more.maxAbsolute);
			}
		}
	return out;
}

/** Two prefixes of one source as one: what a single run over both would have left. */
export function mergeResidentFields(
	prev: ResidentSourceField,
	next: ResidentSourceField,
	/** The domain of every leaf, in the order of the sums. */
	leafDomains: readonly string[],
): ResidentSourceField {
	const { dimension, sums: before } = prev.replicateSums;
	const after = next.replicateSums.sums;
	const replicates = prev.replicateSums.roots.length;
	const leaves = leafDomains.length;
	if (
		prev.sourceId !== next.sourceId ||
		dimension !== 3 ||
		next.replicateSums.dimension !== 3 ||
		next.replicateSums.roots.length !== replicates ||
		before.length !== replicates * leaves * 3 ||
		after.length !== before.length
	)
		throw new Error('resident-prefixes-disagree');
	const roots = prev.replicateSums.roots.map((count, r) => count + next.replicateSums.roots[r]!);
	const sums = new Float64Array(before.length);
	const meanExtensive = new Float64Array(leaves * 3);
	const domains = [...new Set(leafDomains)].sort();
	const domainAt = new Map(domains.map((key, i) => [key, i * 3] as const));
	const perReplicate = new Float64Array(replicates * domains.length * 3);
	for (let r = 0, i = 0; r < replicates; r++) {
		const each = roots[r]! > 0 ? 1 / roots[r]! : 0;
		const base = r * domains.length * 3;
		for (let leaf = 0; leaf < leaves; leaf++) {
			const to = base + domainAt.get(leafDomains[leaf]!)!;
			for (let c = 0; c < 3; c++, i++) {
				const sum = before[i]! + after[i]!;
				sums[i] = sum;
				meanExtensive[leaf * 3 + c]! += (sum * each) / replicates;
				perReplicate[to + c]! += sum * each;
			}
		}
	}
	const domainMoments = new Map<
		string,
		{ readonly flux: readonly [number, number, number]; readonly covariance: number[][] | null }
	>();
	for (const [i, key] of domains.entries()) {
		const of = (r: number, c: number) => perReplicate[(r * domains.length + i) * 3 + c]!;
		const flux: [number, number, number] = [0, 0, 0];
		for (let r = 0; r < replicates; r++)
			for (let c = 0; c < 3; c++) flux[c]! += of(r, c) / replicates;
		const covariance =
			replicates < 2
				? null
				: flux.map((a, c) =>
						flux.map((b, d) => {
							let sum = 0;
							for (let r = 0; r < replicates; r++) sum += (of(r, c) - a) * (of(r, d) - b);
							return sum / (replicates * (replicates - 1));
						}),
					);
		domainMoments.set(key, { flux, covariance });
	}
	const [a, b] = [prev.ledger, next.ledger];
	return {
		sourceId: prev.sourceId,
		replicateSums: { roots, dimension, sums },
		meanExtensive,
		domainMoments,
		ledger: {
			launchPower: a.launchPower + b.launchPower,
			diffuseTerminatedPower: a.diffuseTerminatedPower + b.diffuseTerminatedPower,
			absorbedPower: a.absorbedPower + b.absorbedPower,
			escapedPower: a.escapedPower + b.escapedPower,
			interceptedPower: a.interceptedPower + b.interceptedPower,
			omittedMassBound: a.omittedMassBound + b.omittedMassBound,
			rouletteResidual: a.rouletteResidual + b.rouletteResidual,
			sensorPower: a.sensorPower + b.sensorPower,
			queries: a.queries + b.queries,
			coincident: a.coincident + b.coincident,
			rouletteKills: a.rouletteKills + b.rouletteKills,
			deposits: a.deposits + b.deposits,
			truncated: a.truncated + b.truncated,
			missed: a.missed + b.missed,
			labels: [...new Set([...a.labels, ...b.labels])],
		},
		casterStats: addedStats(prev.casterStats, next.casterStats, replicates),
		aimedStats: addedStats(prev.aimedStats, next.aimedStats, replicates),
		undecidedCount: prev.undecidedCount + next.undecidedCount,
		totalRoots: prev.totalRoots + next.totalRoots,
		elapsedMs: prev.elapsedMs + next.elapsedMs,
	};
}

/**
 * What the store read, with the sources that the GPU keeps. Their cells are in their own sums. Like
 * a root of the store, one that was cut short leaves light uncounted, and the field provisional.
 */
export function withResidentSources(
	stored: RawReceiverField,
	fields: ReadonlyMap<string, ResidentSourceField>,
	gains: Readonly<Record<string, number>>,
): RawReceiverField {
	if (fields.size === 0) return stored;
	const sources = { ...stored.sources };
	let { status, omittedMassBound } = stored;
	for (const [sourceId, { totalRoots, ledger }] of fields) {
		sources[sourceId] = {
			sourceId,
			baseGain: gains[sourceId] ?? 1,
			roots: totalRoots,
			misses: ledger.missed,
		};
		omittedMassBound += ledger.omittedMassBound;
		if (ledger.truncated > 0) status = 'provisional';
	}
	return { ...stored, sources, status, omittedMassBound };
}
