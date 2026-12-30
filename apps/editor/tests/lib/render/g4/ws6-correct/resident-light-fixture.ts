/** Light of one source as a GPU would leave it. What it adds up are eighths, so prefixes merge bit for bit. */
import type { ResidentPhotonSourceResult } from '$lib/render/g4/solve-help';

type Asked = { sourceId: string; firstOrdinal: number; rootsPerReplicate: number };

export function residentLightOf(
	{ sourceId, rootsPerReplicate, firstOrdinal }: Asked,
	mesh: { readonly cells: readonly { isLeaf: boolean; cellId: string }[] },
	replicates: number,
): ResidentPhotonSourceResult {
	const leaves = mesh.cells.filter((cell) => cell.isLeaf).length;
	const sums = new Float64Array(replicates * leaves * 3);
	const stats = Array.from({ length: replicates }, () => ({ positiveRoots: 0, absoluteTotal: 0, maxAbsolute: 0 }));
	for (let r = 0; r < replicates; r++)
		for (let root = firstOrdinal; root < firstOrdinal + rootsPerReplicate; root++) {
			const light = (1 + ((root * 13 + r * 5) % 11)) / 8;
			for (let c = 0; c < 3; c++) sums[(r * leaves + ((root * 7 + r) % leaves)) * 3 + c]! += light;
			stats[r]!.positiveRoots++;
			stats[r]!.absoluteTotal += light;
			stats[r]!.maxAbsolute = Math.max(stats[r]!.maxAbsolute, light);
		}
	const meanExtensive = new Float64Array(leaves * 3);
	for (let i = 0; i < sums.length; i++)
		meanExtensive[i % meanExtensive.length]! += sums[i]! / (replicates * rootsPerReplicate);
	const none = { absorbedPower: 0, escapedPower: 0, interceptedPower: 0, omittedMassBound: 0, rouletteResidual: 0, sensorPower: 0 };
	return {
		sourceId,
		replicateSums: { roots: new Array<number>(replicates).fill(rootsPerReplicate), dimension: 3, sums },
		meanExtensive,
		domainMoments: new Map(),
		jointMoment: { flux: [0, 0, 0], covariance: null },
		uMoments: null,
		ledger: { ...none, launchPower: 1, diffuseTerminatedPower: 1, queries: 0, coincident: 0, rouletteKills: 0, deposits: 0, truncated: 0, missed: 0, labels: [] },
		casterStats: new Map(),
		aimedStats: new Map(),
		undecidedDeposits: [],
		undecidedCount: 0,
		totalRoots: replicates * rootsPerReplicate,
		elapsedMs: 0,
	};
}
