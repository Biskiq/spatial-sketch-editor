/**
 * G4 Stage 5a · Pilot-trained, frozen directional guides and rough-event
 * launch tables (A5, A6, D7).
 *
 * Tables are normalized spherical histograms fitted only from independent
 * pilot samples. Smoothing and a positive floor keep unseen bins sampleable;
 * defensive mixtures provide the unconditional base-support guarantee.
 */
import type { Vec3 } from '../atmosphere/types';
import { tangentFrame } from '../emitters/sampling';
import {
	dot3,
	freezeContract,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPositiveInteger,
} from './contract';
import type { DirectionProposalComponent, DirectionSample } from './sampling-proposal';

const PI = Math.PI;
const TWO_PI = 2 * PI;

function mix32(value: number): number {
	let x = value >>> 0;
	x ^= x >>> 16;
	x = Math.imul(x, 0x7feb352d) >>> 0;
	x ^= x >>> 15;
	x = Math.imul(x, 0x846ca68b) >>> 0;
	x ^= x >>> 16;
	return x >>> 0;
}

function hashNumber(hash: number, value: number): number {
	const scaled = Number.isFinite(value) ? Math.round(value * 1e9) : 0;
	const low = scaled | 0;
	const high = Math.floor(scaled / 4294967296) | 0;
	return mix32(hash ^ low ^ Math.imul(high + 1, 0x9e3779b9));
}

function sampleSignature(samples: readonly PilotDirectionalSample[]): number {
	let hash = 0x5a17c9e3;
	for (const sample of samples) {
		hash = hashNumber(hash, sample.direction[0]);
		hash = hashNumber(hash, sample.direction[1]);
		hash = hashNumber(hash, sample.direction[2]);
		hash = hashNumber(hash, sample.weight);
	}
	return hash;
}

export type PilotDirectionalSample = {
	readonly direction: Vec3;
	/** Nonnegative importance weight from an independent training pilot. */
	readonly weight: number;
};

export type DirectionalGuideOptions = {
	readonly id: string;
	readonly axis: Vec3;
	/** Cosine bounds of the guide domain; default [0, 1] hemisphere. */
	readonly cosMin?: number;
	readonly cosMax?: number;
	readonly rows: number;
	readonly cols: number;
	/** Fraction of the frozen proposal assigned to the uniform floor. */
	readonly floorShare: number;
	readonly smoothingPasses?: number;
	readonly trainingSamples: readonly PilotDirectionalSample[];
	/** Snapshot/target/material generation provenance used for edit invalidation. */
	readonly trainingProvenance: string;
	readonly pilotRootCount?: number;
};

export type DirectionalGuideStats = {
	readonly rows: number;
	readonly cols: number;
	readonly cellCount: number;
	readonly cellsWithPilotSupport: number;
	readonly emptyCells: number;
	readonly floorShare: number;
	readonly smoothingPasses: number;
	readonly uniformDensity: number;
	readonly minDensity: number;
	readonly maxDensity: number;
	readonly minDensityOverUniform: number;
	readonly storageBytes: number;
	readonly trainingSamples: number;
	readonly usedSamples: number;
	readonly totalTrainingWeight: number;
	readonly pilotRootCount: number;
};

export type DirectionalGuide = DirectionProposalComponent & {
	readonly kind: 'learned-table';
	readonly key: string;
	readonly trainingProvenance: string;
	readonly rows: number;
	readonly cols: number;
	readonly cosMin: number;
	readonly cosMax: number;
	readonly floorShare: number;
	readonly smoothingPasses: number;
	readonly cellDensity: readonly number[];
	readonly stats: DirectionalGuideStats;
	readonly isCurrent: (currentProvenance: string) => boolean;
};

function normalizeDirection(direction: Vec3): Vec3 {
	const length = Math.hypot(direction[0], direction[1], direction[2]);
	if (!(length > 0) || !Number.isFinite(length))
		throw new Error('Guide axis/direction must be finite and nonzero.');
	return [direction[0] / length, direction[1] / length, direction[2] / length];
}

function cellOf(
	direction: Vec3,
	axis: Vec3,
	tangent: Vec3,
	bitangent: Vec3,
	cosMin: number,
	cosMax: number,
	rows: number,
	cols: number,
): number {
	const cos = dot3(direction, axis);
	if (cos < cosMin - 1e-12 || cos > cosMax + 1e-12) return -1;
	const clampedCos = Math.min(cosMax - 1e-15, Math.max(cosMin, cos));
	const j = Math.min(
		rows - 1,
		Math.max(0, Math.floor(((clampedCos - cosMin) / (cosMax - cosMin)) * rows)),
	);
	let phi = Math.atan2(dot3(direction, bitangent), dot3(direction, tangent));
	if (phi < 0) phi += TWO_PI;
	const i = Math.min(cols - 1, Math.max(0, Math.floor((phi / TWO_PI) * cols)));
	return j * cols + i;
}

export function fitDirectionalGuide(options: DirectionalGuideOptions): DirectionalGuide {
	if (!isNonEmptyString(options.id)) throw new Error('Directional guide id is required.');
	if (!isNonEmptyString(options.trainingProvenance))
		throw new Error('Directional guide requires trainingProvenance.');
	if (!isPositiveInteger(options.rows) || !isPositiveInteger(options.cols))
		throw new Error('Directional guide rows and cols must be positive integers.');
	const cosMin = options.cosMin ?? 0;
	const cosMax = options.cosMax ?? 1;
	if (
		!isFiniteNumber(cosMin) ||
		!isFiniteNumber(cosMax) ||
		cosMin < -1 ||
		cosMax > 1 ||
		!(cosMax > cosMin)
	)
		throw new Error('Directional guide requires -1 <= cosMin < cosMax <= 1.');
	if (!isNonNegativeFinite(options.floorShare) || options.floorShare > 1)
		throw new Error('Directional guide floorShare must lie in [0, 1].');
	const smoothingPasses = options.smoothingPasses ?? 0;
	if (!Number.isInteger(smoothingPasses) || smoothingPasses < 0 || smoothingPasses > 8)
		throw new Error('Directional guide smoothingPasses must be an integer in [0, 8].');
	if (!Array.isArray(options.trainingSamples))
		throw new Error('Directional guide requires a trainingSamples array.');
	const axis = normalizeDirection(options.axis);
	const [tangent, bitangent] = tangentFrame(axis);
	const rows = options.rows;
	const cols = options.cols;
	const cellCount = rows * cols;
	const dCos = (cosMax - cosMin) / rows;
	const dPhi = TWO_PI / cols;
	const cellArea = dCos * dPhi;
	const domainSolidAngle = TWO_PI * (cosMax - cosMin);
	const uniformDensity = 1 / domainSolidAngle;

	const masses = new Float64Array(cellCount);
	const pilotSupported = new Uint8Array(cellCount);
	let totalWeight = 0;
	let usedSamples = 0;
	for (const sample of options.trainingSamples) {
		if (!isNonNegativeFinite(sample.weight))
			throw new Error('Pilot sample weight must be finite and nonnegative.');
		if (!(sample.weight > 0)) continue;
		const direction = normalizeDirection(sample.direction);
		const cell = cellOf(direction, axis, tangent, bitangent, cosMin, cosMax, rows, cols);
		if (cell < 0) continue;
		masses[cell] = masses[cell]! + sample.weight;
		pilotSupported[cell] = 1;
		totalWeight += sample.weight;
		usedSamples += 1;
	}
	let cellsWithPilotSupport = 0;
	for (let index = 0; index < cellCount; index += 1)
		cellsWithPilotSupport += pilotSupported[index]!;
	if (usedSamples === 0 || !(totalWeight > 0)) {
		for (let index = 0; index < cellCount; index += 1) masses[index] = 1 / cellCount;
		totalWeight = 0;
	} else {
		for (let index = 0; index < cellCount; index += 1) masses[index] = masses[index]! / totalWeight;
	}
	for (let pass = 0; pass < smoothingPasses; pass += 1) {
		const next = new Float64Array(cellCount);
		for (let j = 0; j < rows; j += 1) {
			for (let i = 0; i < cols; i += 1) {
				let value = 0;
				let weightSum = 0;
				for (let dj = -1; dj <= 1; dj += 1) {
					const jj = j + dj;
					if (jj < 0 || jj >= rows) continue;
					for (let di = -1; di <= 1; di += 1) {
						const ii = (((i + di) % cols) + cols) % cols;
						const weight = (dj === 0 ? 2 : 1) * (di === 0 ? 2 : 1);
						value += weight * masses[jj * cols + ii]!;
						weightSum += weight;
					}
				}
				next[j * cols + i] = weightSum > 0 ? value / weightSum : 0;
			}
		}
		masses.set(next);
	}
	let massSum = 0;
	for (let index = 0; index < cellCount; index += 1) massSum += masses[index]!;
	if (!(massSum > 0)) {
		for (let index = 0; index < cellCount; index += 1) masses[index] = 1 / cellCount;
		massSum = 1;
	}
	const rawDensity = new Float64Array(cellCount);
	for (let index = 0; index < cellCount; index += 1)
		rawDensity[index] = masses[index]! / massSum / cellArea;
	const density = new Float64Array(cellCount);
	let flooredMass = 0;
	for (let index = 0; index < cellCount; index += 1) {
		density[index] =
			(1 - options.floorShare) * rawDensity[index]! + options.floorShare * uniformDensity;
		flooredMass += density[index]! * cellArea;
	}
	for (let index = 0; index < cellCount; index += 1) density[index] = density[index]! / flooredMass;
	const cdf = new Float64Array(cellCount);
	let running = 0;
	for (let index = 0; index < cellCount; index += 1) {
		running += density[index]! * cellArea;
		cdf[index] = running;
	}
	cdf[cellCount - 1] = 1;
	let minDensity = Number.POSITIVE_INFINITY;
	let maxDensity = 0;
	let emptyCells = 0;
	for (let index = 0; index < cellCount; index += 1) {
		const value = density[index]!;
		if (value < minDensity) minDensity = value;
		if (value > maxDensity) maxDensity = value;
		if (!(value > 0)) emptyCells += 1;
	}
	const trainingSamples = options.trainingSamples.length;
	const pilotRootCount = options.pilotRootCount ?? trainingSamples;
	const storageBytes = cellCount * 8 * 2 + 512;
	const signature = sampleSignature(options.trainingSamples);
	const key = [
		'g4-directional-guide/v1',
		options.id,
		axis.join(','),
		cosMin,
		cosMax,
		rows,
		cols,
		options.floorShare,
		smoothingPasses,
		options.trainingProvenance,
		trainingSamples,
		signature,
	].join('|');
	const stats: DirectionalGuideStats = freezeContract({
		rows,
		cols,
		cellCount,
		cellsWithPilotSupport,
		emptyCells,
		floorShare: options.floorShare,
		smoothingPasses,
		uniformDensity,
		minDensity: Number.isFinite(minDensity) ? minDensity : 0,
		maxDensity,
		minDensityOverUniform: Number.isFinite(minDensity) ? minDensity / uniformDensity : 0,
		storageBytes,
		trainingSamples,
		usedSamples,
		totalTrainingWeight: totalWeight,
		pilotRootCount,
	});
	const cellDensity = Object.freeze(Array.from(density));
	const sampleIndex = (uChoice: number, u1: number, u2: number): DirectionSample => {
		if (
			!isFiniteNumber(uChoice) ||
			uChoice < 0 ||
			uChoice > 1 ||
			!isFiniteNumber(u1) ||
			u1 < 0 ||
			u1 >= 1 ||
			!isFiniteNumber(u2) ||
			u2 < 0 ||
			u2 >= 1
		)
			throw new Error(
				'Directional guide sample coordinates must use uChoice in [0, 1] and cell coordinates in [0, 1).',
			);
		let lo = 0;
		let hi = cellCount - 1;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (cdf[mid]! <= uChoice) lo = mid + 1;
			else hi = mid;
		}
		const cell = lo;
		const j = Math.floor(cell / cols);
		const i = cell % cols;
		// Keep values very close to 1 strictly inside the selected cell after
		// floating-point rounding, so sample.pdf always matches pdf(direction).
		const cellU1 = Math.min(u1, 1 - 1e-12);
		const cellU2 = Math.min(u2, 1 - 1e-12);
		const cos = cosMin + (j + cellU1) * dCos;
		const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
		const phi = (i + cellU2) * dPhi;
		const x = sin * Math.cos(phi);
		const y = sin * Math.sin(phi);
		return {
			direction: [
				x * tangent[0] + y * bitangent[0] + cos * axis[0],
				x * tangent[1] + y * bitangent[1] + cos * axis[1],
				x * tangent[2] + y * bitangent[2] + cos * axis[2],
			],
			pdf: cellDensity[cell]!,
		};
	};
	const guide: DirectionalGuide = Object.freeze({
		id: options.id,
		kind: 'learned-table' as const,
		measure: 'direction-density' as const,
		storageBytes,
		key,
		trainingProvenance: options.trainingProvenance,
		rows,
		cols,
		cosMin,
		cosMax,
		floorShare: options.floorShare,
		smoothingPasses,
		cellDensity,
		stats,
		isCurrent: (currentProvenance: string) => currentProvenance === options.trainingProvenance,
		pdf(direction: Vec3): number {
			const cell = cellOf(direction, axis, tangent, bitangent, cosMin, cosMax, rows, cols);
			return cell < 0 ? 0 : cellDensity[cell]!;
		},
		sample(u1: number, u2: number, u3: number): DirectionSample {
			return sampleIndex(u1, u2, u3);
		},
	});
	return guide;
}

export function isDirectionalGuideCurrent(
	guide: DirectionalGuide,
	currentProvenance: string,
): boolean {
	return guide.trainingProvenance === currentProvenance;
}

export function estimateDirectionalGuideStorageBytes(guide: DirectionalGuide): number {
	return guide.storageBytes;
}
