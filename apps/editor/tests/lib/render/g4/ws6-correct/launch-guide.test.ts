import { describe, expect, it } from 'vitest';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { concentricDisc, coneDirection, coneSolidAngle, tangentFrame } from '$lib/render/emitters/sampling';
import {
	conditionalProposalRatio,
	createDiscoveryEvidenceCollector,
	createFaceTableFreezeCursor,
	createGeometryLaunchGuide,
	createGuidedLaunchCursor,
	createMixtureEvaluationCursor,
	createReceiverLaunchGuide,
	discoveryWaveIntervalsFromDiagnostics,
	distantEligibleLaunchFaces,
	drawLaunchFaceCoordinates,
	estimateLaunchGuideReservationBytes,
	evaluateMixturePdf,
	freezeFaceBinTable,
	freezeLaunchGuide,
	frozenPilotProvenance,
	guidedScoreScale,
	HALF_PRNG_STEP,
	LAUNCH_GUIDE_BASE_SHARE,
	LAUNCH_GUIDE_BIN_COUNT,
	LAUNCH_GUIDE_FACE_TABLE_BYTES_PER_TARGET,
	LAUNCH_GUIDE_SHARED_BOUNDS_BYTES_PER_TARGET,
	classifyFaceBinTable,
	launchFaceBin,
	launchFaceCoordinatesIfInside,
	launchFacePoint,
	launchFaceTableMultiplier,
	launchGuidePayloadBytes,
	localEligibleLaunchFaces,
	normalizeLaunchBoxGeometries,
	proposalOriginFromLaunchGuide,
	sampleGuidedLaunch,
	uniformFaceBinTable,
	validateLaunchFaceTable,
	validateLaunchGuide,
	validateLaunchGuideAgainstEstimation,
	validateLaunchGuideForAperture,
	validateLaunchGuideProvenance,
	type DiscoveryRootRecord,
	type DistantGuideBase,
	type FaceBinDiscoveryEvidence,
	type GuidedLaunchBase,
	type GuidedLaunchUniforms,
	type LaunchBoxGeometry,
	type LaunchGuide,
	type LaunchGuideProvenance,
	type LocalGuideBase,
} from '$lib/render/g4/launch-guide';

function makeRng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let x = state;
		x = Math.imul(x ^ (x >>> 15), x | 1);
		x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
		return ((x ^ (x >>> 14)) >>> 0) / 4294967296 + 0.5 / 4294967296;
	};
}

function drawUniforms(rng: () => number): GuidedLaunchUniforms {
	return {
		pos1: rng(),
		pos2: rng(),
		dir1: rng(),
		dir2: rng(),
		choice: rng(),
		fallback: rng(),
	};
}

function uniformsWith(partial: Partial<GuidedLaunchUniforms> = {}): GuidedLaunchUniforms {
	return {
		pos1: 0.37,
		pos2: 0.61,
		dir1: 0.23,
		dir2: 0.79,
		choice: 0.44,
		fallback: 0.5,
		...partial,
	};
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const normalize = (a: Vec3): Vec3 => {
	const len = Math.hypot(a[0], a[1], a[2]);
	return [a[0] / len, a[1] / len, a[2] / len];
};

const UNIT_BOX: LaunchBoxGeometry = {
	targetId: 'box-a',
	occurrencePath: 'occ/a',
	min: [0, 0, 0],
	max: [1, 1, 1],
};

const APERTURE = {
	center: [0.5, 0.5, 0.5] as Vec3,
	radius: 4,
	launchDistance: 5,
};

function insideApertureDisc(
	aperture: { readonly center: Vec3; readonly radius: number; readonly launchDistance: number },
	omega: Vec3,
	origin: Vec3,
): boolean {
	const planeCenter = add(aperture.center, scale(omega, aperture.launchDistance));
	const offset = sub(origin, planeCenter);
	const perpendicular = sub(offset, scale(omega, dot(offset, omega)));
	const radial = Math.hypot(perpendicular[0], perpendicular[1], perpendicular[2]);
	return radial <= aperture.radius + 1e-12 * Math.max(1, aperture.radius);
}

function makeFixedOmegaDistantBase(
	omegaInput: Vec3,
	aperture: { readonly center: Vec3; readonly radius: number; readonly launchDistance: number },
	options: { readonly deltaDirection?: boolean; readonly deltaPosition?: boolean } = {},
): DistantGuideBase {
	const omega = normalize(omegaInput);
	const deltaDirection = options.deltaDirection ?? true;
	const deltaPosition = options.deltaPosition ?? false;
	const pdfPosition = 1 / (Math.PI * aperture.radius * aperture.radius);
	return {
		kind: 'distant',
		aperture,
		sampleBase(uniforms) {
			const [dx, dy] = concentricDisc(uniforms.pos1, uniforms.pos2);
			const [t, b] = tangentFrame(omega);
			const planeCenter = add(aperture.center, scale(omega, aperture.launchDistance));
			const radialOffset = add(scale(t, dx * aperture.radius), scale(b, dy * aperture.radius));
			return {
				origin: deltaPosition ? planeCenter : add(planeCenter, radialOffset),
				direction: scale(omega, -1),
				pdfPosition,
				pdfDirection: deltaDirection ? 1 : 1,
				deltaPosition,
				deltaDirection,
			};
		},
		evaluatePositionPdf(candidateOmega, origin) {
			if (!insideApertureDisc(aperture, candidateOmega, origin)) return 0;
			return pdfPosition;
		},
	};
}

function makeConeDistantBase(
	axisInput: Vec3,
	halfAngle: number,
	aperture: { readonly center: Vec3; readonly radius: number; readonly launchDistance: number },
): DistantGuideBase {
	const axis = normalize(axisInput);
	const solidAngle = coneSolidAngle(halfAngle);
	const pdfDirection = 1 / solidAngle;
	const pdfPosition = 1 / (Math.PI * aperture.radius * aperture.radius);
	return {
		kind: 'distant',
		aperture,
		sampleBase(uniforms) {
			const omega = coneDirection(
				{ kind: 'cone', direction: axis, angularRadius: halfAngle },
				uniforms.dir1,
				uniforms.dir2,
			);
			const [dx, dy] = concentricDisc(uniforms.pos1, uniforms.pos2);
			const [t, b] = tangentFrame(omega);
			const planeCenter = add(aperture.center, scale(omega, aperture.launchDistance));
			const radialOffset = add(scale(t, dx * aperture.radius), scale(b, dy * aperture.radius));
			return {
				origin: add(planeCenter, radialOffset),
				direction: scale(omega, -1),
				pdfPosition,
				pdfDirection,
				deltaPosition: false,
				deltaDirection: false,
			};
		},
		evaluatePositionPdf(candidateOmega, origin) {
			if (!insideApertureDisc(aperture, candidateOmega, origin)) return 0;
			return pdfPosition;
		},
	};
}

function makeUniformSphereLocalBase(
	origin: Vec3,
	options: { readonly deltaPosition?: boolean; readonly pdfPosition?: number } = {},
): LocalGuideBase {
	const deltaPosition = options.deltaPosition ?? true;
	const pdfPosition = options.pdfPosition ?? 1;
	const pdfDirection = 1 / (4 * Math.PI);
	const directionFrom = (u1: number, u2: number): Vec3 => {
		const cosT = 1 - 2 * u1;
		const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
		const phi = 2 * Math.PI * u2;
		return [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)];
	};
	return {
		kind: 'local',
		sampleBase(uniforms) {
			return {
				origin,
				direction: directionFrom(uniforms.dir1, uniforms.dir2),
				pdfPosition,
				pdfDirection,
				deltaPosition,
				deltaDirection: false,
			};
		},
		evaluateDirectionPdf() {
			return pdfDirection;
		},
	};
}

function makeConePointBase(
	origin: Vec3,
	axisInput: Vec3,
	cosOuter: number,
	options: { readonly deltaDirection?: boolean } = {},
): LocalGuideBase {
	const axis = normalize(axisInput);
	const deltaDirection = options.deltaDirection ?? false;
	const pdfCone = 1 / (2 * Math.PI * (1 - cosOuter));
	const [tangent, bitangent] = tangentFrame(axis);
	return {
		kind: 'local',
		sampleBase(uniforms) {
			if (deltaDirection) {
				return {
					origin,
					direction: axis,
					pdfPosition: 1,
					pdfDirection: 1,
					deltaPosition: true,
					deltaDirection: true,
				};
			}
			const cosT = 1 - uniforms.dir1 * (1 - cosOuter);
			const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
			const phi = 2 * Math.PI * uniforms.dir2;
			const x = sinT * Math.cos(phi);
			const y = sinT * Math.sin(phi);
			const direction: Vec3 = [
				x * tangent[0] + y * bitangent[0] + cosT * axis[0],
				x * tangent[1] + y * bitangent[1] + cosT * axis[1],
				x * tangent[2] + y * bitangent[2] + cosT * axis[2],
			];
			return {
				origin,
				direction,
				pdfPosition: 1,
				pdfDirection: pdfCone,
				deltaPosition: true,
				deltaDirection: false,
			};
		},
		evaluateDirectionPdf(_origin, direction) {
			return dot(direction, axis) >= cosOuter ? pdfCone : 0;
		},
	};
}

function makeCosineLocalBase(
	origin: Vec3,
	normalInput: Vec3,
	options: { readonly deltaPosition?: boolean; readonly pdfPosition?: number } = {},
): LocalGuideBase {
	const normal = normalize(normalInput);
	const deltaPosition = options.deltaPosition ?? true;
	const pdfPosition = options.pdfPosition ?? 1;
	const [tangent, bitangent] = tangentFrame(normal);
	return {
		kind: 'local',
		sampleBase(uniforms) {
			const r = Math.sqrt(Math.max(0, Math.min(1, uniforms.dir1)));
			const phi = 2 * Math.PI * uniforms.dir2;
			const x = r * Math.cos(phi);
			const y = r * Math.sin(phi);
			const z = Math.sqrt(Math.max(0, 1 - uniforms.dir1));
			const direction: Vec3 = [
				x * tangent[0] + y * bitangent[0] + z * normal[0],
				x * tangent[1] + y * bitangent[1] + z * normal[1],
				x * tangent[2] + y * bitangent[2] + z * normal[2],
			];
			return {
				origin,
				direction,
				pdfPosition,
				pdfDirection: z / Math.PI,
				deltaPosition,
				deltaDirection: false,
			};
		},
		evaluateDirectionPdf(_origin, direction) {
			const cos = dot(direction, normal);
			return cos > 0 ? cos / Math.PI : 0;
		},
	};
}

function makeSkyGridBase(
	aperture: { readonly center: Vec3; readonly radius: number; readonly launchDistance: number },
	floorShare = 0.25,
): DistantGuideBase {
	const rows = 4;
	const cols = 8;
	const dTheta = Math.PI / rows;
	const dPhi = (2 * Math.PI) / cols;
	const cellSolidAngles: number[] = [];
	for (let row = 0; row < rows; row++) {
		const cos0 = Math.cos(row * dTheta);
		const cos1 = Math.cos((row + 1) * dTheta);
		for (let col = 0; col < cols; col++) cellSolidAngles.push(Math.abs(cos0 - cos1) * dPhi);
	}
	const floorPdf = 1 / (4 * Math.PI);
	const pdfPosition = 1 / (Math.PI * aperture.radius * aperture.radius);
	const evaluateDirection = (omega: Vec3): number => {
		const theta = Math.acos(Math.max(-1, Math.min(1, omega[1])));
		let phi = Math.atan2(omega[2], omega[0]);
		if (phi < 0) phi += 2 * Math.PI;
		const row = Math.min(rows - 1, Math.floor(theta / dTheta));
		const col = Math.min(cols - 1, Math.floor(phi / dPhi));
		const cell = row * cols + col;
		return floorShare * floorPdf + ((1 - floorShare) / (rows * cols)) / cellSolidAngles[cell]!;
	};
	return {
		kind: 'distant',
		aperture,
		sampleBase(uniforms) {
			let omega: Vec3;
			if (uniforms.choice < floorShare) {
				const cosT = 1 - 2 * uniforms.dir1;
				const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
				const phi = 2 * Math.PI * uniforms.dir2;
				omega = [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)];
			} else {
				const cellFraction = (uniforms.choice - floorShare) / (1 - floorShare);
				const cell = Math.min(rows * cols - 1, Math.floor(cellFraction * rows * cols));
				const row = Math.floor(cell / cols);
				const col = cell % cols;
				const cos0 = Math.cos(row * dTheta);
				const cos1 = Math.cos((row + 1) * dTheta);
				const cosT = cos0 + uniforms.dir1 * (cos1 - cos0);
				const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
				const phi = (col + uniforms.dir2) * dPhi;
				omega = [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)];
			}
			const [dx, dy] = concentricDisc(uniforms.pos1, uniforms.pos2);
			const [t, b] = tangentFrame(omega);
			const planeCenter = add(aperture.center, scale(omega, aperture.launchDistance));
			return {
				origin: add(planeCenter, add(scale(t, dx * aperture.radius), scale(b, dy * aperture.radius))),
				direction: scale(omega, -1),
				pdfPosition,
				pdfDirection: evaluateDirection(omega),
				deltaPosition: false,
				deltaDirection: false,
			};
		},
		evaluatePositionPdf(candidateOmega, origin) {
			return insideApertureDisc(aperture, candidateOmega, origin) ? pdfPosition : 0;
		},
	};
}

function geometryGuide(boxes: readonly LaunchBoxGeometry[], supportKey = 'support/v1'): LaunchGuide {
	const result = createGeometryLaunchGuide({ supportKey, boxes });
	if (!result.ok) throw new Error(`geometry guide failed: ${result.issues[0]?.code}`);
	return result.value;
}

const FROZEN_PROVENANCE: LaunchGuideProvenance = frozenPilotProvenance({
	pilotKind: 'discovery',
	pilotMeasurementEpoch: 'pilot-measure-1',
	pilotDesignEpoch: 'pilot-design-1',
	pilotRandomizationIds: ['pilot-rand-discovery-1'],
	discoveryWaveIntervals: [{ wave: 0, firstOrdinal: 0, count: 1024 }],
});

const DISJOINT_ESTIMATION = {
	measurementEpoch: 'est-measure-1',
	designEpoch: 'est-design-1',
	randomizationIds: ['est-rand-0', 'est-rand-1'],
	proposalEpoch: 'proposal-epoch-1',
};

function evidenceForFaces(
	boxes: readonly LaunchBoxGeometry[],
	faceEntries: readonly { readonly faceSlot: number; readonly weights: readonly number[]; readonly rootSquaredSum: number }[],
): readonly (readonly FaceBinDiscoveryEvidence[])[] {
	const normalized = normalizeLaunchBoxGeometries(boxes);
	if (!normalized.ok) throw new Error('normalize failed');
	return normalized.value.map((box) => {
		const geometry = createGeometryLaunchGuide({ supportKey: 'probe', boxes: [box] });
		if (!geometry.ok) throw new Error('probe failed');
		const faces = geometry.value.boxes[0]!.faces.length;
		const perFace: FaceBinDiscoveryEvidence[] = [];
		for (let slot = 0; slot < faces; slot++) {
			const entry = faceEntries.find((candidate) => candidate.faceSlot === slot);
			if (entry)
				perFace.push({
					weights: [...entry.weights],
					rootSquaredSum: entry.rootSquaredSum,
				});
			else
				perFace.push({
					weights: new Array<number>(LAUNCH_GUIDE_BIN_COUNT).fill(0),
					rootSquaredSum: 0,
				});
		}
		return perFace;
	});
}

function receiverGuide(
	boxes: readonly LaunchBoxGeometry[],
	evidence: readonly (readonly FaceBinDiscoveryEvidence[])[],
	options: { readonly supportKey?: string; readonly pilotKey?: string } = {},
): LaunchGuide {
	const result = createReceiverLaunchGuide({
		supportKey: options.supportKey ?? 'support/v1',
		pilotKey: options.pilotKey ?? 'pilot-key-1',
		boxes,
		evidence,
		provenance: FROZEN_PROVENANCE,
	});
	if (!result.ok) throw new Error(`receiver guide failed: ${result.issues[0]?.code}: ${result.issues[0]?.message}`);
	return result.value;
}

describe('WS6-correct launch guide · tables and geometry', () => {
	it('classifies uniform fallback conditions and fitted tables at the exact thresholds', () => {
		const empty = classifyFaceBinTable(new Array<number>(64).fill(0), 0);
		expect(empty.ok).toBe(true);
		if (empty.ok) expect(empty.value.reason).toBe('empty');

		const zeroRoots = classifyFaceBinTable(new Array<number>(64).fill(1), 0);
		expect(zeroRoots.ok).toBe(true);
		if (zeroRoots.ok) {
			expect(zeroRoots.value.reason).toBe('zero-root-squares');
			expect(zeroRoots.value.table.mode).toBe('uniform');
		}

		// Two equal populated bins: S = 2, sumSq = 0.5, varianceTerm = 31.
		const twoBins = new Array<number>(64).fill(0);
		twoBins[3] = 1;
		twoBins[40] = 1;
		const lowEss = classifyFaceBinTable(twoBins, 4 / 31.9);
		expect(lowEss.ok).toBe(true);
		if (lowEss.ok) {
			expect(lowEss.value.reason).toBe('low-ess');
			expect(lowEss.value.table.mode).toBe('uniform');
		}
		const fitted = classifyFaceBinTable(twoBins, 4 / 32);
		expect(fitted.ok).toBe(true);
		if (fitted.ok) {
			expect(fitted.value.regime).toBe('fitted');
			expect(fitted.value.ess).toBeCloseTo(32, 12);
			expect(fitted.value.table.mode).toBe('fitted');
			const table = fitted.value.table;
			expect(table.cdf[0]).toBe(0);
			expect(table.cdf[64]).toBe(1);
			const expectedBin3 = 1 / 128 + 1 / 4;
			expect(table.cdf[4]! - table.cdf[3]!).toBeCloseTo(expectedBin3, 14);
			expect(table.cdf[41]! - table.cdf[40]!).toBeCloseTo(expectedBin3, 14);
			expect(table.cdf[1]! - table.cdf[0]!).toBeCloseTo(1 / 128, 14);
			expect(launchFaceTableMultiplier(table, 3)).toBeCloseTo(64 * expectedBin3, 12);
			expect(launchFaceTableMultiplier(table, 0)).toBeCloseTo(64 / 128, 12);
		}

		// Near-uniform weights with ess exactly 32 are regularized back to uniform.
		const nearUniform = new Array<number>(64).fill(1);
		nearUniform[0] = 8;
		const S = nearUniform.reduce((sum, value) => sum + value, 0);
		const regularized = classifyFaceBinTable(nearUniform, (S * S) / 32);
		expect(regularized.ok).toBe(true);
		if (regularized.ok) {
			expect(regularized.value.reason).toBe('regularized');
			expect(regularized.value.table.mode).toBe('uniform');
		}
		const strong = classifyFaceBinTable(nearUniform, (S * S) / 400);
		expect(strong.ok).toBe(true);
		if (strong.ok) {
			expect(strong.value.regime).toBe('fitted');
			expect(strong.value.table.mode).toBe('fitted');
		}

		// The classifier rejects nonfinite or negative weights.
		const negative = classifyFaceBinTable(twoBins.map((value, index) => (index === 0 ? -1 : value)), 1);
		expect(negative.ok).toBe(false);
		const nonfinite = classifyFaceBinTable(twoBins.map((value, index) => (index === 0 ? Number.NaN : value)), 1);
		expect(nonfinite.ok).toBe(false);
	});

	it('freezes the 65-entry CDF deterministically and validates mutations', () => {
		const weights = new Array<number>(64).fill(0);
		weights[0] = 8;
		weights[9] = 2;
		const tableResult = freezeFaceBinTable(weights, 100 / 32);
		expect(tableResult.ok).toBe(true);
		if (!tableResult.ok) return;
		const table = tableResult.value;
		expect(table.mode).toBe('fitted');
		expect(validateLaunchFaceTable(table)).toEqual([]);
		let sum = 0;
		for (let bin = 0; bin < 64; bin++) sum += table.cdf[bin + 1]! - table.cdf[bin]!;
		expect(sum).toBeCloseTo(1, 14);

		const broken = {
			mode: 'fitted' as const,
			cdf: table.cdf.map((value, index) => (index === 5 ? table.cdf[5]! + 0.5 : value)),
		};
		expect(validateLaunchFaceTable(broken).length).toBeGreaterThan(0);
		const zeroWidth = {
			mode: 'fitted' as const,
			cdf: table.cdf.map((value, index) => (index === 5 ? table.cdf[4]! : value)),
		};
		expect(validateLaunchFaceTable(zeroWidth).length).toBeGreaterThan(0);
		const unnormalized = {
			mode: 'fitted' as const,
			cdf: table.cdf.map((value, index) => (index === 64 ? 0.99 : value)),
		};
		expect(validateLaunchFaceTable(unnormalized).length).toBeGreaterThan(0);
		const uniform = uniformFaceBinTable();
		expect(validateLaunchFaceTable(uniform)).toEqual([]);
		for (let bin = 0; bin < 64; bin++) expect(launchFaceTableMultiplier(uniform, bin)).toBe(1);
	});

	it('draws and evaluates every bin with the upper-bound rule and endpoint interiorization', () => {
		const uniform = uniformFaceBinTable();
		const uniformDraw = drawLaunchFaceCoordinates(uniform, 0.3, 0.7);
		expect(uniformDraw.ok).toBe(true);
		if (uniformDraw.ok) {
			expect(uniformDraw.value.s).toBe(0.3);
			expect(uniformDraw.value.t).toBe(0.7);
			expect(uniformDraw.value.bin).toBe(
				Math.floor(0.3 * 8) * 8 + Math.floor(0.7 * 8),
			);
		}
		const zeroDraw = drawLaunchFaceCoordinates(uniform, 0, 0);
		expect(zeroDraw.ok).toBe(true);
		if (zeroDraw.ok) {
			expect(zeroDraw.value.s).toBe(HALF_PRNG_STEP);
			expect(zeroDraw.value.t).toBe(HALF_PRNG_STEP);
			expect(zeroDraw.value.bin).toBe(0);
		}
		const endpointDraw = drawLaunchFaceCoordinates(uniform, 1, 1);
		expect(endpointDraw.ok).toBe(true);
		if (endpointDraw.ok) {
			expect(endpointDraw.value.bin).toBe(63);
			expect(endpointDraw.value.s).toBeLessThan(1);
		}
		expect(launchFaceBin(0, 0)).toBe(0);
		expect(launchFaceBin(1, 1)).toBe(63);
		expect(launchFaceBin(1, 0)).toBe(56);
		expect(launchFaceBin(0, 1)).toBe(7);
		expect(launchFaceBin(1.1, 0)).toBe(-1);
		expect(launchFaceBin(Number.NaN, 0)).toBe(-1);

		const weights = new Array<number>(64).fill(0);
		weights[3] = 10;
		weights[27] = 4;
		weights[63] = 1;
		const fitted = freezeFaceBinTable(weights, 1);
		expect(fitted.ok).toBe(true);
		if (!fitted.ok) return;
		const table = fitted.value;
		expect(table.mode).toBe('fitted');
		let previousEnd = 0;
		for (let bin = 0; bin < 64; bin++) {
			const start = table.cdf[bin]!;
			const end = table.cdf[bin + 1]!;
			const mid = 0.5 * (start + end);
			const drawn = drawLaunchFaceCoordinates(table, mid, 0.4);
			expect(drawn.ok).toBe(true);
			if (!drawn.ok) continue;
			expect(drawn.value.bin).toBe(bin);
			const firstIndex = Math.floor(bin / 8);
			const secondIndex = bin % 8;
			expect(drawn.value.s).toBeGreaterThanOrEqual(firstIndex / 8);
			expect(drawn.value.s).toBeLessThan((firstIndex + 1) / 8);
			expect(drawn.value.t).toBeGreaterThanOrEqual(secondIndex / 8);
			expect(drawn.value.t).toBeLessThan((secondIndex + 1) / 8);
			// Upper-bound selection: the left edge belongs to this bin.
			const left = drawLaunchFaceCoordinates(table, start, 0.4);
			expect(left.ok).toBe(true);
			if (left.ok) expect(left.value.bin).toBe(bin);
			expect(launchFaceTableMultiplier(table, bin)).toBeCloseTo(64 * (end - start), 10);
			previousEnd = end;
		}
		expect(previousEnd).toBe(1);
	});

	it('derives faces, sheet pairs, canonical ordering and rejects degenerate boxes', () => {
		const normalized = normalizeLaunchBoxGeometries([
			{ targetId: 'b', occurrencePath: 'occ/b', min: [0, 0, 0], max: [1, 1, 1] },
			{ targetId: 'a', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
		]);
		expect(normalized.ok).toBe(true);
		if (normalized.ok) {
			expect(normalized.value.map((entry) => entry.occurrencePath)).toEqual(['occ/a', 'occ/b']);
		}
		const duplicate = normalizeLaunchBoxGeometries([
			{ targetId: 'a', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
			{ targetId: 'b', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
		]);
		expect(duplicate.ok).toBe(false);
		if (!duplicate.ok) expect(duplicate.issues[0]!.code).toBe('duplicate-occurrence-path');

		const line = createGeometryLaunchGuide({
			supportKey: 'support/v1',
			boxes: [{ targetId: 'line', occurrencePath: 'occ/line', min: [0, 0, 0], max: [1, 0, 0] }],
		});
		expect(line.ok).toBe(false);
		if (!line.ok) expect(line.issues[0]!.code).toBe('degenerate-launch-box');

		const sheet = geometryGuide([
			{ targetId: 'sheet', occurrencePath: 'occ/sheet', min: [0, 0, 1], max: [1, 1, 1] },
		]);
		expect(sheet.boxes[0]!.faces.length).toBe(2);
		expect(sheet.boxes[0]!.faces.map((face) => face.faceIndex)).toEqual([4, 5]);
		expect(sheet.boxes[0]!.faces.map((face) => face.normal)).toEqual([
			[0, 0, -1],
			[0, 0, 1],
		]);
		const faces = sheet.boxes[0]!.faces;
		expect(faces[1]!.coordAxes).toEqual([0, 1]);
		expect(launchFacePoint(sheet.boxes[0]!, faces[1]!, 0.25, 0.75)).toEqual([0.25, 0.75, 1]);
		expect(launchFacePoint(sheet.boxes[0]!, faces[1]!, 1.2, 0)).toBeNull();
		const coords = launchFaceCoordinatesIfInside(sheet.boxes[0]!, faces[1]!, [0.25, 0.75, 1]);
		expect(coords).toEqual({ s: 0.25, t: 0.75 });
		expect(launchFaceCoordinatesIfInside(sheet.boxes[0]!, faces[1]!, [1.25, 0.75, 1])).toBeNull();

		const cube = geometryGuide([UNIT_BOX]);
		expect(cube.boxes[0]!.faces.length).toBe(6);
		expect(cube.boxes[0]!.faces.map((face) => face.faceIndex)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(cube.boxes[0]!.faces[0]!.center).toEqual([0, 0.5, 0.5]);
		expect(cube.boxes[0]!.faces[1]!.center).toEqual([1, 0.5, 0.5]);
		expect(cube.boxes[0]!.faces[2]!.center).toEqual([0.5, 0, 0.5]);
		expect(cube.boxes[0]!.faces[4]!.coordAxes).toEqual([0, 1]);
		expect(cube.boxes[0]!.faces[5]!.coordAxes).toEqual([0, 1]);
		expect(cube.boxes[0]!.faces[0]!.area).toBe(1);
	});

	it('orders eligible faces by axis then sign with projected-area and centre weights', () => {
		const cube = geometryGuide([UNIT_BOX]);
		const omega = normalize([1, 1, 1]);
		const distant = distantEligibleLaunchFaces(cube.boxes[0]!, omega);
		expect(distant.map((entry) => entry.faceIndex)).toEqual([1, 3, 5]);
		for (const entry of distant) expect(entry.probability).toBeCloseTo(1 / 3, 12);

		const stretched = geometryGuide([
			{ targetId: 'stretch', occurrencePath: 'occ/stretch', min: [0, 0, 0], max: [1, 2, 3] },
		]);
		const faces = distantEligibleLaunchFaces(stretched.boxes[0]!, omega);
		expect(faces.map((entry) => entry.slot)).toEqual([1, 3, 5]);
		const totalArea = 6 + 3 + 2;
		expect(faces[0]!.probability).toBeCloseTo(6 / totalArea, 12);
		expect(faces[1]!.probability).toBeCloseTo(3 / totalArea, 12);
		expect(faces[2]!.probability).toBeCloseTo(2 / totalArea, 12);
		expect(faces[0]!.weight).toBeCloseTo(6 / Math.sqrt(3), 12);

		// Back faces (c <= 1e-12) are never eligible.
		expect(distantEligibleLaunchFaces(cube.boxes[0]!, [0, 0, -1]).map((entry) => entry.faceIndex)).toEqual([4]);
		expect(distantEligibleLaunchFaces(cube.boxes[0]!, [0, 0, 0])).toEqual([]);

		const localOrigin: Vec3 = [-1, -1, -1];
		const local = localEligibleLaunchFaces(cube.boxes[0]!, localOrigin);
		expect(local.map((entry) => entry.slot)).toEqual([0, 2, 4]);
		expect(local.map((entry) => entry.faceIndex)).toEqual([0, 2, 4]);
		for (const entry of local) expect(entry.probability).toBeCloseTo(1 / 3, 12);

		// A point inside the box sees no valid front face.
		expect(localEligibleLaunchFaces(cube.boxes[0]!, [0.5, 0.5, 0.5])).toEqual([]);
		// A point on a face plane has h = 0 and is excluded.
		expect(localEligibleLaunchFaces(geometryGuide([
			{ targetId: 'sheet', occurrencePath: 'occ/sheet', min: [0, 0, 1], max: [1, 1, 1] },
		]).boxes[0]!, [0.5, 0.5, 1])).toEqual([]);
	});
});

describe('WS6-correct launch guide · distant/sky and local mixtures', () => {
	it('samples a distant delta sun position mixture with exact normalized PDFs and p/q <= 4', () => {
		const guide = geometryGuide([UNIT_BOX]);
		const base = makeFixedOmegaDistantBase([0, 0, 1], APERTURE, { deltaDirection: true });
		const p = 1 / (Math.PI * APERTURE.radius * APERTURE.radius);
		const omega: Vec3 = [0, 0, 1];
		const rng = makeRng(0x123456);
		let targetCount = 0;
		let baseCount = 0;
		let integralSum = 0;
		let integralHits = 0;
		const samples = 8000;
		for (let index = 0; index < samples; index++) {
			const uniforms = drawUniforms(rng);
			const result = sampleGuidedLaunch({ guide, uniforms, base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.deltaDirection).toBe(true);
			expect(result.deltaPosition).toBe(false);
			expect(result.pdfDirection).toBe(1);
			expect(result.trace.basePdf).toBeCloseTo(p, 12);
			expect(result.trace.mixturePdf).toBeGreaterThan(0);
			expect(result.pdfPosition).toBe(result.trace.mixturePdf);
			const ratio = conditionalProposalRatio(result.trace);
			expect(ratio).toBeGreaterThanOrEqual(0);
			expect(ratio).toBeLessThanOrEqual(4 + 1e-9);
			const evaluated = evaluateMixturePdf(guide, {
				kind: 'distant',
				origin: result.origin,
				omega,
				basePositionPdf: result.trace.basePdf,
			});
			expect(evaluated.ok).toBe(true);
			if (evaluated.ok) {
				expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
				expect(evaluated.basePdf).toBe(result.trace.basePdf);
				expect(evaluated.boxDensities.length).toBe(1);
				if (result.trace.target === 0) {
					expect(evaluated.boxDensities[0]).toBeCloseTo(1, 12);
					expect(result.trace.mixturePdf).toBeCloseTo(p / 4 + 0.75, 12);
					expect(result.trace.face).toBe(5);
					const expectedDraw = drawLaunchFaceCoordinates(
						guide.boxes[0]!.tables[5]!,
						uniforms.pos1,
						uniforms.pos2,
					);
					expect(expectedDraw.ok).toBe(true);
					if (expectedDraw.ok) expect(result.trace.bin).toBe(expectedDraw.value.bin);
				} else {
					expect(result.trace.target).toBe(-1);
					expect(result.trace.face).toBe(-1);
					expect(result.trace.bin).toBe(-1);
					expect(result.trace.mixturePdf).toBeCloseTo(
						p / 4 + 0.75 * (evaluated.boxDensities[0] ?? 0),
						12,
					);
				}
			}
			if (uniforms.fallback >= LAUNCH_GUIDE_BASE_SHARE) {
				if (result.trace.target === 0) targetCount++;
				else baseCount++;
			} else {
				baseCount++;
			}
			// E[f/q] over the mixture distribution equals the projected area 1 m².
			if (
				result.origin[0] >= 0 &&
				result.origin[0] <= 1 &&
				result.origin[1] >= 0 &&
				result.origin[1] <= 1
			) {
				integralHits++;
				integralSum += 1 / result.trace.mixturePdf;
			}
		}
		expect(targetCount / samples).toBeGreaterThan(0.71);
		expect(targetCount / samples).toBeLessThan(0.79);
		expect(baseCount / samples).toBeGreaterThan(0.21);
		expect(integralHits).toBeGreaterThan(4000);
		expect(integralSum / samples).toBeCloseTo(1, 1);
		expect(Math.abs(integralSum / samples - 1)).toBeLessThan(0.04);

		// Base share integral is 1/4 over the disc, target share is 3/4 across boxes.
		expect(p * Math.PI * APERTURE.radius * APERTURE.radius).toBeCloseTo(1, 15);
		const table = guide.boxes[0]!.tables[5]!;
		let faceMass = 0;
		for (let bin = 0; bin < 64; bin++)
			faceMass += (3 / 4) * (launchFaceTableMultiplier(table, bin) ?? 0) * (1 / 64);
		expect(faceMass).toBeCloseTo(0.75, 12);
	});

	it('samples a local isotropic point mixture with exact direction density and solid-angle integral', () => {
		const box: LaunchBoxGeometry = {
			targetId: 'local',
			occurrencePath: 'occ/local',
			min: [-0.5, -0.5, 1],
			max: [0.5, 0.5, 2],
		};
		const guide = geometryGuide([box]);
		const origin: Vec3 = [0, 0, 0];
		const base = makeUniformSphereLocalBase(origin);
		const p = 1 / (4 * Math.PI);
		const rng = makeRng(0x777);
		const samples = 6000;
		let targetCount = 0;
		let integralSum = 0;
		for (let index = 0; index < samples; index++) {
			const uniforms = drawUniforms(rng);
			const result = sampleGuidedLaunch({ guide, uniforms, base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.deltaPosition).toBe(true);
			expect(result.deltaDirection).toBe(false);
			expect(result.pdfPosition).toBe(1);
			expect(result.origin).toEqual(origin);
			expect(result.trace.basePdf).toBeCloseTo(p, 12);
			expect(result.pdfDirection).toBe(result.trace.mixturePdf);
			expect(conditionalProposalRatio(result.trace)).toBeLessThanOrEqual(4 + 1e-9);
			const evaluated = evaluateMixturePdf(guide, {
				kind: 'local',
				origin,
				direction: result.direction,
				baseDirectionPdf: result.trace.basePdf,
			});
			expect(evaluated.ok).toBe(true);
			if (evaluated.ok) {
				expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
				if (result.trace.target === 0) {
					expect(result.trace.face).toBe(4);
					const dz = result.direction[2];
					expect(dz).toBeGreaterThan(0);
					expect(evaluated.boxDensities[0]).toBeCloseTo(1 / (dz * dz * dz), 10);
					expect(result.trace.mixturePdf).toBeCloseTo(p / 4 + 0.75 / (dz * dz * dz), 10);
					targetCount++;
				} else {
					expect(result.trace.face).toBe(-1);
				}
			}
			const d = result.direction;
			if (d[2] > 0) {
				const tHit = 1 / d[2];
				const x = d[0] * tHit;
				const y = d[1] * tHit;
				if (x >= -0.5 && x <= 0.5 && y >= -0.5 && y <= 0.5) {
					integralSum += 1 / result.trace.mixturePdf;
				}
			}
		}
		expect(targetCount / samples).toBeGreaterThan(0.71);
		expect(targetCount / samples).toBeLessThan(0.79);
		const solidAngle = 4 * Math.atan(0.25 / Math.sqrt(1.5));
		expect(Math.abs(integralSum / samples - solidAngle)).toBeLessThan(0.04);
	});

	it('falls back to base density inside a box, on face planes and with no valid front face', () => {
		const box: LaunchBoxGeometry = {
			targetId: 'inside',
			occurrencePath: 'occ/inside',
			min: [0, 0, 0],
			max: [1, 1, 1],
		};
		const guide = geometryGuide([box]);
		const origin: Vec3 = [0.5, 0.5, 0.5];
		const base = makeUniformSphereLocalBase(origin);
		const p = 1 / (4 * Math.PI);
		const result = sampleGuidedLaunch({
			guide,
			uniforms: uniformsWith({ fallback: 0.6 }),
			base,
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.trace.target).toBe(-1);
		expect(result.trace.basePdf).toBeCloseTo(p, 12);
		expect(result.trace.mixturePdf).toBeCloseTo(p, 12);
		expect(result.pdfDirection).toBeCloseTo(p, 12);
		const evaluated = evaluateMixturePdf(guide, {
			kind: 'local',
			origin,
			direction: result.direction,
			baseDirectionPdf: p,
		});
		expect(evaluated.ok).toBe(true);
		if (evaluated.ok) {
			expect(evaluated.boxDensities[0]).toBeCloseTo(p, 12);
			expect(evaluated.mixturePdf).toBeCloseTo(p, 12);
		}

		// Three boxes that all see no front face contribute p each; q remains p.
		const three = geometryGuide([
			{ targetId: 'a', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
			{ targetId: 'b', occurrencePath: 'occ/b', min: [-0.5, -0.5, -0.5], max: [1.5, 1.5, 1.5] },
			{ targetId: 'c', occurrencePath: 'occ/c', min: [0.25, 0.25, 0.25], max: [0.75, 0.75, 0.75] },
		]);
		const threeEval = evaluateMixturePdf(three, {
			kind: 'local',
			origin,
			direction: result.direction,
			baseDirectionPdf: p,
		});
		expect(threeEval.ok).toBe(true);
		if (threeEval.ok) {
			expect(threeEval.boxDensities).toEqual([p, p, p]);
			expect(threeEval.mixturePdf).toBeCloseTo(p, 12);
		}

		// A point exactly on a sheet plane sees h = 0 and falls back.
		const sheet = geometryGuide([
			{ targetId: 'sheet', occurrencePath: 'occ/sheet', min: [0, 0, 1], max: [1, 1, 1] },
		]);
		const onPlane = sampleGuidedLaunch({
			guide: sheet,
			uniforms: uniformsWith({ fallback: 0.55 }),
			base: makeUniformSphereLocalBase([0.5, 0.5, 1]),
		});
		expect(onPlane.ok).toBe(true);
		if (onPlane.ok) expect(onPlane.trace.target).toBe(-1);
	});

	it('accepts guided directions outside cone and cosine support with zero base density and closed weight', () => {
		const frontBox: LaunchBoxGeometry = {
			targetId: 'front',
			occurrencePath: 'occ/front',
			min: [-0.5, -0.5, 1],
			max: [0.5, 0.5, 2],
		};
		const coneGuide = geometryGuide([frontBox]);
		const coneBase = makeConePointBase([0, 0, 0], [0, 1, 0], 0.95);
		const coneResult = sampleGuidedLaunch({
			guide: coneGuide,
			uniforms: uniformsWith({ fallback: 0.8 }),
			base: coneBase,
		});
		expect(coneResult.ok).toBe(true);
		if (coneResult.ok) {
			expect(coneResult.trace.target).toBe(0);
			expect(coneResult.trace.basePdf).toBe(0);
			expect(coneResult.trace.mixturePdf).toBeGreaterThan(0);
			expect(conditionalProposalRatio(coneResult.trace)).toBe(0);
		}

		const backBox: LaunchBoxGeometry = {
			targetId: 'back',
			occurrencePath: 'occ/back',
			min: [-0.5, -0.5, -2],
			max: [0.5, 0.5, -1],
		};
		const cosineBackGuide = geometryGuide([backBox]);
		const cosineBackBase = makeCosineLocalBase([0, 0, 0], [0, 0, 1]);
		const cosineBack = sampleGuidedLaunch({
			guide: cosineBackGuide,
			uniforms: uniformsWith({ fallback: 0.8 }),
			base: cosineBackBase,
		});
		expect(cosineBack.ok).toBe(true);
		if (cosineBack.ok) {
			expect(cosineBack.trace.target).toBe(0);
			expect(cosineBack.trace.basePdf).toBe(0);
			expect(cosineBack.trace.mixturePdf).toBeGreaterThan(0);
			expect(cosineBack.direction[2]).toBeLessThan(0);
		}

		// In-support cosine sampling keeps the sampled base density and position metadata.
		const cosineGuide = geometryGuide([frontBox]);
		for (let index = 0; index < 16; index++) {
			const base = makeCosineLocalBase(
				[0, 0, 0],
				[0, 0, 1],
				index % 2 === 0 ? {} : { deltaPosition: false, pdfPosition: 4 },
			);
			const result = sampleGuidedLaunch({
				guide: cosineGuide,
				uniforms: drawUniforms(makeRng(0x900 + index)),
				base,
			});
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			const expectedPdfPosition = index % 2 === 0 ? 1 : 4;
			expect(result.pdfPosition).toBe(expectedPdfPosition);
			expect(result.deltaPosition).toBe(index % 2 === 0);
			expect(result.pdfDirection).toBeGreaterThan(0);
			if (result.trace.target === 0) {
				const cos = result.direction[2];
				expect(result.trace.basePdf).toBeCloseTo(cos / Math.PI, 10);
				expect(result.trace.basePdf).toBeGreaterThan(0);
			}
		}
	});

	it('samples overlapping, coincident, obscured and remote boxes without visibility weighting', () => {
		const aperture = { center: [0, 0, 0] as Vec3, radius: 30, launchDistance: 50 };
		const base = makeFixedOmegaDistantBase([0, 0, 1], aperture, { deltaDirection: true });
		const p = 1 / (Math.PI * aperture.radius * aperture.radius);
		const rng = makeRng(0x424242);

		// Hidden box B lies behind box A on the same ray; both stay in the PDF.
		const occluded = geometryGuide([
			{ targetId: 'front', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
			{ targetId: 'hidden', occurrencePath: 'occ/b', min: [0, 0, -1], max: [1, 1, 0] },
		]);
		let box0Targets = 0;
		let box1Targets = 0;
		const samples = 6000;
		for (let index = 0; index < samples; index++) {
			const uniforms = drawUniforms(rng);
			const result = sampleGuidedLaunch({ guide: occluded, uniforms, base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			if (result.trace.target === 0) box0Targets++;
			if (result.trace.target === 1) box1Targets++;
			const evaluated = evaluateMixturePdf(occluded, {
				kind: 'distant',
				origin: result.origin,
				omega: [0, 0, 1],
				basePositionPdf: p,
			});
			expect(evaluated.ok).toBe(true);
			if (evaluated.ok) {
				expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
				if (result.origin[0] >= 0 && result.origin[0] <= 1 && result.origin[1] >= 0 && result.origin[1] <= 1) {
					expect(evaluated.boxDensities[0]).toBeCloseTo(1, 12);
					expect(evaluated.boxDensities[1]).toBeCloseTo(1, 12);
					expect(evaluated.mixturePdf).toBeCloseTo(p / 4 + 0.75, 12);
				}
			}
		}
		expect(box0Targets / samples).toBeGreaterThan(0.33);
		expect(box0Targets / samples).toBeLessThan(0.42);
		expect(box1Targets / samples).toBeGreaterThan(0.33);
		expect(box1Targets / samples).toBeLessThan(0.42);
		// Uniform box selection receives 3/(4C) each, independent of face area.
		const hidden = evaluateMixturePdf(occluded, {
			kind: 'distant',
			origin: [0.5, 0.5, 50] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(hidden.ok).toBe(true);
		if (hidden.ok) {
			expect(hidden.boxDensities[0]).toBeCloseTo(1, 12);
			expect(hidden.boxDensities[1]).toBeCloseTo(1, 12);
			expect(hidden.mixturePdf).toBeCloseTo(p / 4 + 0.375 * 2, 12);
		}
		const outside = evaluateMixturePdf(occluded, {
			kind: 'distant',
			origin: [5, 5, 50] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(outside.ok).toBe(true);
		if (outside.ok) {
			expect(outside.boxDensities).toEqual([0, 0]);
			expect(outside.mixturePdf).toBeCloseTo(p / 4, 12);
		}

		// Area ratio 100:1 still sends equal box shares; face density differs by area.
		const areaRatio = geometryGuide([
			{ targetId: 'big', occurrencePath: 'occ/a', min: [-5, -5, 0], max: [5, 5, 1] },
			{ targetId: 'small', occurrencePath: 'occ/b', min: [10, 10, 0], max: [11, 11, 1] },
		]);
		let bigTargets = 0;
		let smallTargets = 0;
		for (let index = 0; index < samples; index++) {
			const result = sampleGuidedLaunch({ guide: areaRatio, uniforms: drawUniforms(rng), base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			if (result.trace.target === 0) bigTargets++;
			if (result.trace.target === 1) smallTargets++;
		}
		expect(bigTargets / samples).toBeGreaterThan(0.33);
		expect(bigTargets / samples).toBeLessThan(0.42);
		expect(smallTargets / samples).toBeGreaterThan(0.33);
		expect(smallTargets / samples).toBeLessThan(0.42);
		const bigCore = evaluateMixturePdf(areaRatio, {
			kind: 'distant',
			origin: [0, 0, 50] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(bigCore.ok).toBe(true);
		if (bigCore.ok) {
			expect(bigCore.boxDensities[0]).toBeCloseTo(1 / 100, 12);
			expect(bigCore.boxDensities[1]).toBe(0);
			expect(bigCore.mixturePdf).toBeCloseTo(p / 4 + 0.375 * 0.01, 12);
		}
		const smallCore = evaluateMixturePdf(areaRatio, {
			kind: 'distant',
			origin: [10.5, 10.5, 50] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(smallCore.ok).toBe(true);
		if (smallCore.ok) {
			expect(smallCore.boxDensities[0]).toBe(0);
			expect(smallCore.boxDensities[1]).toBeCloseTo(1, 12);
			expect(smallCore.mixturePdf).toBeCloseTo(p / 4 + 0.375, 12);
		}

		// Coincident boxes add their density terms and remain distinct targets.
		const coincident = geometryGuide([
			{ targetId: 'a', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
			{ targetId: 'b', occurrencePath: 'occ/b', min: [0, 0, 0], max: [1, 1, 1] },
		]);
		const coincidentEval = evaluateMixturePdf(coincident, {
			kind: 'distant',
			origin: [0.5, 0.5, 50] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(coincidentEval.ok).toBe(true);
		if (coincidentEval.ok) {
			expect(coincidentEval.boxDensities).toEqual([1, 1]);
			expect(coincidentEval.mixturePdf).toBeCloseTo(p / 4 + 0.75, 12);
		}
	});

	it('selects faces by area, ties by axis then sign, and handles oblique omega round trips', () => {
		const aperture = { center: [0, 0, 0] as Vec3, radius: 10, launchDistance: 20 };
		const omega = normalize([1, 1, 1]);
		const base = makeFixedOmegaDistantBase(omega, aperture, { deltaDirection: true });
		const stretched = geometryGuide([
			{ targetId: 'stretch', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 2, 3] },
		]);
		for (const [fraction, expectedSlot] of [
			[0.05, 1],
			[0.56, 3],
			[0.9, 5],
		] as const) {
			const result = sampleGuidedLaunch({
				guide: stretched,
				uniforms: uniformsWith({ fallback: 0.25 + 0.75 * fraction }),
				base,
			});
			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.trace.target).toBe(0);
				expect(result.trace.face).toBe(expectedSlot);
				const evaluated = evaluateMixturePdf(stretched, {
					kind: 'distant',
					origin: result.origin,
					omega,
					basePositionPdf: result.trace.basePdf,
				});
				expect(evaluated.ok).toBe(true);
				if (evaluated.ok) expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
			}
		}

		const cube = geometryGuide([UNIT_BOX]);
		const cubeBase = makeFixedOmegaDistantBase(omega, APERTURE, { deltaDirection: true });
		for (const [fraction, expectedSlot] of [
			[0.2, 1],
			[0.5, 3],
			[0.85, 5],
			[1 / 3, 3],
		] as const) {
			const result = sampleGuidedLaunch({
				guide: cube,
				uniforms: uniformsWith({ fallback: Math.min(0.999999, 0.25 + 0.75 * fraction) }),
				base: cubeBase,
			});
			expect(result.ok).toBe(true);
			if (result.ok) expect(result.trace.face).toBe(expectedSlot);
		}

		// Local face ties are axis-then-sign ordered too.
		const localCube = geometryGuide([UNIT_BOX]);
		const localBase = makeUniformSphereLocalBase([-1, -1, -1]);
		for (const [fraction, expectedSlot] of [
			[0, 0],
			[0.5, 2],
			[0.9, 4],
		] as const) {
			const result = sampleGuidedLaunch({
				guide: localCube,
				uniforms: uniformsWith({ fallback: 0.25 + 0.75 * fraction }),
				base: localBase,
			});
			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.trace.target).toBe(0);
				expect(result.trace.face).toBe(expectedSlot);
			}
		}
	});

	it('interiorizes exact zero and endpoint face coordinates through sampling round trips', () => {
		const guide = geometryGuide([UNIT_BOX]);
		const base = makeFixedOmegaDistantBase([0, 0, 1], APERTURE, { deltaDirection: true });
		for (const uniforms of [
			uniformsWith({ fallback: 0.6, pos1: 0, pos2: 0 }),
			uniformsWith({ fallback: 0.6, pos1: 1, pos2: 1 }),
		] as const) {
			const result = sampleGuidedLaunch({ guide, uniforms, base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.trace.target).toBe(0);
			expect(result.trace.face).toBe(5);
			const expectedDraw = drawLaunchFaceCoordinates(
				guide.boxes[0]!.tables[5]!,
				uniforms.pos1,
				uniforms.pos2,
			);
			expect(expectedDraw.ok).toBe(true);
			if (expectedDraw.ok) expect(result.trace.bin).toBe(expectedDraw.value.bin);
			const evaluated = evaluateMixturePdf(guide, {
				kind: 'distant',
				origin: result.origin,
				omega: [0, 0, 1],
				basePositionPdf: result.trace.basePdf,
			});
			expect(evaluated.ok).toBe(true);
			if (evaluated.ok) expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
		}
	});
});

describe('WS6-correct launch guide · receiver-fitted tables and frozen provenance', () => {
	it('fits a face table from evidence, samples all bins with floor support, and conserves mixture mass', () => {
		const weights = new Array<number>(64).fill(0);
		weights[0] = 8;
		weights[9] = 2;
		const evidence = evidenceForFaces([UNIT_BOX], [
			{ faceSlot: 5, weights, rootSquaredSum: 100 / 32 },
		]);
		const guide = receiverGuide([UNIT_BOX], evidence);
		expect(guide.mode).toBe('receiver');
		expect(guide.provenance.kind).toBe('frozen-pilot');
		expect(guide.pilotKey).toBe('pilot-key-1');
		expect(validateLaunchGuide(guide)).toEqual([]);
		expect(validateLaunchGuideProvenance(guide, DISJOINT_ESTIMATION)).toEqual([]);
		const tables = guide.boxes[0]!.tables;
		expect(tables[5]!.mode).toBe('fitted');
		for (let slot = 0; slot < 5; slot++) expect(tables[slot]!.mode).toBe('uniform');
		expect(validateLaunchFaceTable(tables[5]!)).toEqual([]);
		const payload = launchGuidePayloadBytes(guide);
		expect(payload.cdfBytes).toBe(6 * 65 * 8);
		expect(payload.sharedBoundsBytes).toBe(52);
		expect(payload.totalPayloadBytes).toBe(3172);
		const cdf = tables[5]!.cdf;
		const binProbability = (bin: number) => cdf[bin + 1]! - cdf[bin]!;
		expect(binProbability(0)).toBeCloseTo(0.4078125, 14);
		expect(binProbability(9)).toBeCloseTo(0.1078125, 14);
		for (let bin = 0; bin < 64; bin++) {
			if (bin === 0 || bin === 9) continue;
			expect(binProbability(bin)).toBeCloseTo(1 / 128, 14);
		}

		const base = makeFixedOmegaDistantBase([0, 0, 1], APERTURE, { deltaDirection: true });
		const p = 1 / (Math.PI * APERTURE.radius * APERTURE.radius);
		const rng = makeRng(0x51f7ed);
		const samples = 30000;
		const targetBins = new Array<number>(64).fill(0);
		let targetRoots = 0;
		let baseRoots = 0;
		for (let index = 0; index < samples; index++) {
			const uniforms = drawUniforms(rng);
			const result = sampleGuidedLaunch({ guide, uniforms, base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.trace.mixturePdf).toBeGreaterThan(0);
			expect(conditionalProposalRatio(result.trace)).toBeLessThanOrEqual(4 + 1e-9);
			const evaluated = evaluateMixturePdf(guide, {
				kind: 'distant',
				origin: result.origin,
				omega: [0, 0, 1],
				basePositionPdf: result.trace.basePdf,
			});
			expect(evaluated.ok).toBe(true);
			if (evaluated.ok) {
				expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
				if (result.trace.target === 0) {
					targetRoots++;
					expect(result.trace.face).toBe(5);
					const expectedDraw = drawLaunchFaceCoordinates(
						tables[5]!,
						uniforms.pos1,
						uniforms.pos2,
					);
					expect(expectedDraw.ok).toBe(true);
					if (expectedDraw.ok) expect(result.trace.bin).toBe(expectedDraw.value.bin);
					const multiplier = launchFaceTableMultiplier(tables[5]!, result.trace.bin);
					expect(multiplier).not.toBeNull();
					expect(result.trace.mixturePdf).toBeCloseTo(p / 4 + 0.75 * (multiplier ?? 0), 10);
					expect(evaluated.boxDensities[0]).toBeCloseTo(multiplier ?? 0, 10);
					targetBins[result.trace.bin] = (targetBins[result.trace.bin] ?? 0) + 1;
					// Project the returned origin back to the face and confirm the bin identity.
					const tHit = result.origin[2] - 1;
					const facePointHit: Vec3 = [
						result.origin[0],
						result.origin[1],
						result.origin[2] - tHit,
					];
					const coordsBack = launchFaceCoordinatesIfInside(guide.boxes[0]!, guide.boxes[0]!.faces[5]!, facePointHit);
					expect(coordsBack).not.toBeNull();
					if (coordsBack) expect(launchFaceBin(coordsBack.s, coordsBack.t)).toBe(result.trace.bin);
				} else {
					baseRoots++;
					expect(result.trace.target).toBe(-1);
					expect(result.trace.face).toBe(-1);
					const density = evaluated.boxDensities[0] ?? 0;
					expect(result.trace.mixturePdf).toBeCloseTo(p / 4 + 0.75 * density, 10);
				}
			}
		}
		expect(targetRoots / samples).toBeGreaterThan(0.71);
		expect(targetRoots / samples).toBeLessThan(0.79);
		expect(baseRoots / samples).toBeGreaterThan(0.21);
		for (let bin = 0; bin < 64; bin++) {
			expect(targetBins[bin]).toBeGreaterThan(0);
			const frequency = (targetBins[bin] ?? 0) / targetRoots;
			const expected = binProbability(bin);
			const tolerance = bin === 0 ? 0.02 : bin === 9 ? 0.015 : 0.006;
			expect(Math.abs(frequency - expected)).toBeLessThan(tolerance);
		}
		const frequencies = targetBins.reduce((sum, count) => sum + count, 0);
		expect(frequencies).toBe(targetRoots);

		// Aperture-plane evaluation respects each fitted bin multiplier.
		const probe = evaluateMixturePdf(guide, {
			kind: 'distant',
			origin: [0.0625, 0.0625, 5.5] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(probe.ok).toBe(true);
		if (probe.ok) {
			const multiplier = launchFaceTableMultiplier(tables[5]!, 0);
			expect(probe.boxDensities[0]).toBeCloseTo(multiplier ?? 0, 10);
			expect(probe.mixturePdf).toBeCloseTo(p / 4 + 0.75 * (multiplier ?? 0), 10);
		}
		const probeBin9 = evaluateMixturePdf(guide, {
			kind: 'distant',
			origin: [0.1875, 0.1875, 5.5] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(probeBin9.ok).toBe(true);
		if (probeBin9.ok) {
			// Face coordinates s = x, t = y; bin 9 = s index 1, t index 1.
			const multiplier = launchFaceTableMultiplier(tables[5]!, 9);
			expect(probeBin9.boxDensities[0]).toBeCloseTo(multiplier ?? 0, 10);
		}
		const outside = evaluateMixturePdf(guide, {
			kind: 'distant',
			origin: [10, 10, 5.5] as Vec3,
			omega: [0, 0, 1],
			basePositionPdf: p,
		});
		expect(outside.ok).toBe(true);
		if (outside.ok) {
			expect(outside.boxDensities[0]).toBe(0);
			expect(outside.mixturePdf).toBeCloseTo(p / 4, 12);
		}

		// Even an unobserved bin keeps the 1/128 floor; all 64 bins are drawable.
		for (let bin = 0; bin < 64; bin++) {
			const mid = 0.5 * (cdf[bin]! + cdf[bin + 1]!);
			const draw = drawLaunchFaceCoordinates(tables[5]!, mid, 0.37);
			expect(draw.ok).toBe(true);
			if (draw.ok) expect(draw.value.bin).toBe(bin);
		}
	}, 20000);

	it('binds pilot provenance, support identity and estimation disjunction', () => {
		const weights = new Array<number>(64).fill(0);
		weights[0] = 8;
		weights[9] = 2;
		const evidence = evidenceForFaces([UNIT_BOX], [
			{ faceSlot: 5, weights, rootSquaredSum: 100 / 32 },
		]);
		const guide = receiverGuide([UNIT_BOX], evidence);
		const origin = proposalOriginFromLaunchGuide(guide);
		expect(origin).toEqual({
			kind: 'frozen-pilot',
			pilotPurpose: 'discovery',
			pilotMeasurementEpoch: 'pilot-measure-1',
			pilotDesignEpoch: 'pilot-design-1',
			pilotRandomizationIds: ['pilot-rand-discovery-1'],
		});
		expect(validateLaunchGuideAgainstEstimation(guide, DISJOINT_ESTIMATION)).toEqual([]);
		expect(
			validateLaunchGuideAgainstEstimation(guide, {
				...DISJOINT_ESTIMATION,
				measurementEpoch: 'pilot-measure-1',
			}).some((entry) => entry.code === 'shared-measurement-epoch'),
		).toBe(true);
		expect(
			validateLaunchGuideAgainstEstimation(guide, {
				...DISJOINT_ESTIMATION,
				designEpoch: 'pilot-design-1',
			}).some((entry) => entry.code === 'shared-design-epoch'),
		).toBe(true);
		expect(
			validateLaunchGuideAgainstEstimation(guide, {
				...DISJOINT_ESTIMATION,
				randomizationIds: ['pilot-rand-discovery-1'],
			}).some((entry) => entry.code === 'shared-pilot-randomization'),
		).toBe(true);
		expect(
			validateLaunchGuideAgainstEstimation(guide, {
				...DISJOINT_ESTIMATION,
				proposalEpoch: 'pilot-design-1',
			}).some((entry) => entry.code === 'shared-proposal-epoch'),
		).toBe(true);
		const collidingPilotKey = receiverGuide([UNIT_BOX], evidence, { pilotKey: 'est-rand-0' });
		expect(
			validateLaunchGuideProvenance(collidingPilotKey, DISJOINT_ESTIMATION).some(
				(entry) => entry.code === 'shared-pilot-key',
			),
		).toBe(true);
		const geometry = geometryGuide([UNIT_BOX], 'support/a');
		const geometryB = geometryGuide([UNIT_BOX], 'support/b');
		expect(geometry.key).not.toBe(geometryB.key);
		expect(proposalOriginFromLaunchGuide(geometry)).toEqual({ kind: 'analytic-fixed' });
		expect(validateLaunchGuideAgainstEstimation(geometry, DISJOINT_ESTIMATION)).toEqual([]);
		expect(validateLaunchGuideForAperture(geometry, { center: [0.5, 0.5, 0.5], radius: 1 })).toEqual([]);
		expect(
			validateLaunchGuideForAperture(geometry, { center: [0.5, 0.5, 0.5], radius: 0.5 }).some(
				(entry) => entry.code === 'face-projection-outside-aperture',
			),
		).toBe(true);
		const farGuide = geometryGuide([
			{ targetId: 'far', occurrencePath: 'occ/far', min: [10, 10, 10], max: [11, 11, 11] },
		]);
		expect(
			validateLaunchGuideForAperture(farGuide, { center: [0.5, 0.5, 0.5], radius: 4 }).some(
				(entry) => entry.code === 'face-projection-outside-aperture',
			),
		).toBe(true);
		expect(validateLaunchGuideForAperture(geometry, { center: [0, 0, 0], radius: 0 }).length).toBeGreaterThan(0);
	});

	it('rejects forged, mutated, stale or mis-shaped guides and evidence', () => {
		const weights = new Array<number>(64).fill(0);
		weights[0] = 8;
		weights[9] = 2;
		const evidence = evidenceForFaces([UNIT_BOX], [
			{ faceSlot: 5, weights, rootSquaredSum: 100 / 32 },
		]);
		const guide = receiverGuide([UNIT_BOX], evidence);
		const clone = JSON.parse(JSON.stringify(guide)) as LaunchGuide;
		expect(validateLaunchGuide(clone)).toEqual([]);
		const candidate = {
			kind: 'distant' as const,
			origin: [0.5, 0.5, 5.5] as Vec3,
			omega: [0, 0, 1] as Vec3,
			basePositionPdf: 1 / (Math.PI * 16),
		};
		const unregistered = evaluateMixturePdf(clone, candidate);
		expect(unregistered.ok).toBe(false);
		if (!unregistered.ok) expect(unregistered.reason).toBe('unregistered-guide');

		// A subtle normalized scroll inside a fitted table still breaks the guide key.
		const adjacentWeights = new Array<number>(64).fill(0);
		adjacentWeights[0] = 8;
		adjacentWeights[1] = 2;
		const mutableGuide = receiverGuide(
			[UNIT_BOX],
			evidenceForFaces([UNIT_BOX], [
				{ faceSlot: 5, weights: adjacentWeights, rootSquaredSum: 100 / 32 },
			]),
		);
		const mutableClone = JSON.parse(JSON.stringify(mutableGuide)) as LaunchGuide;
		const cdf = [...mutableClone.boxes[0]!.tables[5]!.cdf];
		cdf[1] = cdf[1]! + 1e-5;
		(mutableClone.boxes[0]!.tables as unknown as unknown[])[5] = { mode: 'fitted', cdf };
		expect(validateLaunchFaceTable({ mode: 'fitted', cdf })).toEqual([]);
		const keyIssues = validateLaunchGuide(mutableClone);
		expect(keyIssues.some((entry) => entry.code === 'launch-guide-key-mismatch')).toBe(true);

		// Mutating a bin to zero width fails CDF validation even on a fresh object.
		const zeroDeltaCdf = [...guide.boxes[0]!.tables[5]!.cdf];
		zeroDeltaCdf[6] = zeroDeltaCdf[5]!;
		expect(
			validateLaunchFaceTable({ mode: 'fitted', cdf: zeroDeltaCdf }).some(
				(entry) => entry.code === 'face-cdf-not-increasing',
			),
		).toBe(true);

		// Removing overlap by moving a box or deleting one must fail validation.
		const occluded = geometryGuide([
			{ targetId: 'front', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
			{ targetId: 'hidden', occurrencePath: 'occ/b', min: [0, 0, -1], max: [1, 1, 0] },
		]);
		const moved = JSON.parse(JSON.stringify(occluded)) as LaunchGuide;
		const movedBoxes = moved.boxes as unknown as {
			min: [number, number, number];
			max: [number, number, number];
		}[];
		movedBoxes[1]!.min[0] = 5;
		movedBoxes[1]!.max[0] = 6;
		expect(
			validateLaunchGuide(moved).some((entry) => entry.code === 'forged-guide-faces'),
		).toBe(true);
		const removed = JSON.parse(JSON.stringify(occluded)) as LaunchGuide;
		(removed.boxes as unknown as unknown[]).pop();
		(removed as unknown as { targets: number }).targets = 1;
		expect(
			validateLaunchGuide(removed).some((entry) => entry.code === 'launch-guide-key-mismatch'),
		).toBe(true);
		const badCount = JSON.parse(JSON.stringify(occluded)) as LaunchGuide;
		(badCount.boxes as unknown as unknown[]).pop();
		expect(
			validateLaunchGuide(badCount).some((entry) => entry.code === 'target-count-mismatch'),
		).toBe(true);

		// Original guide is deeply immutable and ignores caller-side array mutation.
		expect(Object.isFrozen(guide)).toBe(true);
		expect(Object.isFrozen(guide.boxes[0]!.tables[5]!.cdf)).toBe(true);
		expect(() => {
			(guide.boxes[0]!.min as unknown as number[])[0] = 99;
		}).toThrow();

		// Nonuniform tables in geometry mode and receiver guides without frozen pilots fail.
		const geometryClone = JSON.parse(JSON.stringify(geometryGuide([UNIT_BOX]))) as LaunchGuide;
		(geometryClone.boxes[0]!.tables as unknown as unknown[])[0] = {
			mode: 'fitted',
			cdf: guide.boxes[0]!.tables[5]!.cdf,
		};
		expect(
			validateLaunchGuide(geometryClone).some((entry) => entry.code === 'geometry-guide-nonuniform-table'),
		).toBe(true);
		const analyticReceiver = createReceiverLaunchGuide({
			supportKey: 'support/v1',
			pilotKey: 'pilot-key-1',
			boxes: [UNIT_BOX],
			evidence,
			provenance: { kind: 'analytic-fixed' },
		});
		expect(analyticReceiver.ok).toBe(false);
		if (!analyticReceiver.ok)
			expect(analyticReceiver.issues.some((entry) => entry.code === 'receiver-guide-requires-frozen-pilot')).toBe(true);
		const emptyReceiver = createReceiverLaunchGuide({
			supportKey: 'support/v1',
			pilotKey: 'pilot-key-1',
			boxes: [],
			evidence: [],
			provenance: FROZEN_PROVENANCE,
		});
		expect(emptyReceiver.ok).toBe(false);
		if (!emptyReceiver.ok)
			expect(emptyReceiver.issues.some((entry) => entry.code === 'empty-receiver-targets')).toBe(true);
		const wrongEvidence = createReceiverLaunchGuide({
			supportKey: 'support/v1',
			pilotKey: 'pilot-key-1',
			boxes: [UNIT_BOX],
			evidence: [evidence[0]!.slice(0, 2)],
			provenance: FROZEN_PROVENANCE,
		});
		expect(wrongEvidence.ok).toBe(false);
		if (!wrongEvidence.ok)
			expect(wrongEvidence.issues.some((entry) => entry.code === 'invalid-guide-evidence')).toBe(true);

		const badPurpose = createGeometryLaunchGuide({
			supportKey: 'support/v1',
			boxes: [UNIT_BOX],
			provenance: {
				kind: 'frozen-pilot',
				pilotKind: 'discovery',
				pilotPurpose: 'training',
				pilotMeasurementEpoch: 'pm',
				pilotDesignEpoch: 'pd',
				pilotRandomizationIds: ['pr'],
				discoveryWaveIntervals: [{ wave: 0, firstOrdinal: 0, count: 10 }],
			} as unknown as LaunchGuideProvenance,
		});
		expect(badPurpose.ok).toBe(false);
		if (!badPurpose.ok)
			expect(badPurpose.issues.some((entry) => entry.code === 'invalid-pilot-purpose')).toBe(true);
		const badWaves = createGeometryLaunchGuide({
			supportKey: 'support/v1',
			boxes: [UNIT_BOX],
			provenance: {
				kind: 'frozen-pilot',
				pilotKind: 'discovery',
				pilotPurpose: 'discovery',
				pilotMeasurementEpoch: 'pm',
				pilotDesignEpoch: 'pd',
				pilotRandomizationIds: ['pr', 'pr'],
				discoveryWaveIntervals: [
					{ wave: 1, firstOrdinal: 0, count: 5 },
					{ wave: 0, firstOrdinal: 0, count: 5 },
				],
			} as unknown as LaunchGuideProvenance,
		});
		expect(badWaves.ok).toBe(false);
		if (!badWaves.ok) {
			const codes = badWaves.issues.map((entry) => entry.code);
			expect(codes).toContain('duplicate-pilot-randomization');
			expect(codes).toContain('discovery-waves-not-ordered');
		}
	});
});

describe('WS6-correct launch guide · delta measures and refusal contracts', () => {
	it('refuses unsupported delta measures and preserves supported delta flags', () => {
		const guide = geometryGuide([UNIT_BOX]);
		const deltaPositionBase = makeFixedOmegaDistantBase([0, 0, 1], APERTURE, {
			deltaDirection: true,
			deltaPosition: true,
		});
		const distantRefused = sampleGuidedLaunch({
			guide,
			uniforms: uniformsWith({ fallback: 0.5 }),
			base: deltaPositionBase,
		});
		expect(distantRefused.ok).toBe(false);
		if (!distantRefused.ok) expect(distantRefused.reason).toBe('unsupported-delta-measure');

		const localDeltaDirection = makeConePointBase([0, 0, 0], [0, 0, 1], 0.9, {
			deltaDirection: true,
		});
		const localRefused = sampleGuidedLaunch({
			guide,
			uniforms: uniformsWith(),
			base: localDeltaDirection,
		});
		expect(localRefused.ok).toBe(false);
		if (!localRefused.ok) expect(localRefused.reason).toBe('unsupported-delta-measure');

		const goodDistant = makeFixedOmegaDistantBase([0, 0, 1], APERTURE, {
			deltaDirection: true,
		});
		const badMassBase: DistantGuideBase = {
			...goodDistant,
			sampleBase: (uniforms) => ({
				...goodDistant.sampleBase(uniforms),
				pdfDirection: 0.5,
				deltaDirection: true,
			}),
		};
		const badMass = sampleGuidedLaunch({ guide, uniforms: uniformsWith(), base: badMassBase });
		expect(badMass.ok).toBe(false);
		if (!badMass.ok) expect(badMass.reason).toBe('invalid-delta-direction-mass');

		const goodLocal = makeUniformSphereLocalBase([0, 0, 0]);
		const badPositionMassBase: LocalGuideBase = {
			...goodLocal,
			sampleBase: (uniforms) => ({
				...goodLocal.sampleBase(uniforms),
				pdfPosition: 0.5,
				deltaPosition: true,
			}),
		};
		const badPositionMass = sampleGuidedLaunch({
			guide,
			uniforms: uniformsWith(),
			base: badPositionMassBase,
		});
		expect(badPositionMass.ok).toBe(false);
		if (!badPositionMass.ok) expect(badPositionMass.reason).toBe('invalid-delta-position-mass');
	});

	it('rejects malformed bases, samples, uniforms and candidate inputs without throwing', () => {
		const guide = geometryGuide([UNIT_BOX]);
		const goodDistant = makeFixedOmegaDistantBase([0, 0, 1], APERTURE);
		const goodLocal = makeUniformSphereLocalBase([0, 0, 0]);
		const invalidBases: unknown[] = [
			null,
			{},
			{ kind: 'other', sampleBase: () => ({}) },
			{ ...goodDistant, aperture: { ...goodDistant.aperture, radius: 0 } },
			{ ...goodDistant, aperture: { ...goodDistant.aperture, launchDistance: 0 } },
			{ ...goodDistant, aperture: { ...goodDistant.aperture, center: [0, 0] } },
			{ ...goodLocal, evaluateDirectionPdf: undefined },
			{ ...goodDistant, sampleBase: undefined },
			{ ...goodLocal, kind: 'distant', evaluatePositionPdf: undefined },
		];
		for (const base of invalidBases) {
			const result = sampleGuidedLaunch({
				guide,
				uniforms: uniformsWith(),
				base: base as GuidedLaunchBase,
			});
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.reason).toBe('invalid-base');
		}

		const badUniformCases: unknown[] = [
			{}, 
			{ ...uniformsWith(), fallback: 1 },
			{ ...uniformsWith(), fallback: -0.1 },
			{ ...uniformsWith(), pos1: Number.NaN },
			{ ...uniformsWith(), dir2: 1.5 },
			{ ...uniformsWith(), choice: 1 },
			null,
		];
		for (const uniforms of badUniformCases) {
			const result = sampleGuidedLaunch({
				guide,
				uniforms: uniforms as GuidedLaunchUniforms,
				base: goodDistant,
			});
			expect(result.ok).toBe(false);
			if (!result.ok)
				expect(['invalid-uniform', 'invalid-uniforms']).toContain(result.reason);
		}

		const throwingBase: DistantGuideBase = {
			...goodDistant,
			sampleBase: () => {
				throw new Error('boom');
			},
		};
		const thrown = sampleGuidedLaunch({ guide, uniforms: uniformsWith(), base: throwingBase });
		expect(thrown.ok).toBe(false);
		if (!thrown.ok) expect(thrown.reason).toBe('base-sampler-error');

		const badSampleBases: GuidedLaunchBase[] = [
			{
				...goodDistant,
				sampleBase: () => {
					const sample = goodDistant.sampleBase(uniformsWith());
					return { ...sample, direction: [0, 0, -2] };
				},
			},
			{
				...goodDistant,
				sampleBase: () => {
					const sample = goodDistant.sampleBase(uniformsWith());
					return { ...sample, origin: [Number.NaN, 0, 0] };
				},
			},
			{
				...goodLocal,
				sampleBase: () => {
					const sample = goodLocal.sampleBase(uniformsWith());
					return { ...sample, pdfDirection: 0, deltaDirection: false };
				},
			},
			{
				...goodDistant,
				sampleBase: () => {
					const sample = goodDistant.sampleBase(uniformsWith());
					return { ...sample, deltaPosition: 'yes' as unknown as boolean };
				},
			},
		];
		for (const base of badSampleBases) {
			const result = sampleGuidedLaunch({ guide, uniforms: uniformsWith(), base });
			expect(result.ok).toBe(false);
		}
		const evaluatorThrows: LocalGuideBase = {
			...goodLocal,
			evaluateDirectionPdf: () => {
				throw new Error('bad evaluator');
			},
		};
		const evalThrow = sampleGuidedLaunch({ guide, uniforms: uniformsWith(), base: evaluatorThrows });
		expect(evalThrow.ok).toBe(false);
		if (!evalThrow.ok) expect(evalThrow.reason).toBe('base-evaluator-error');

		const candidateIssues = [
			evaluateMixturePdf(guide, null as unknown as never),
			evaluateMixturePdf(guide, {
				kind: 'distant',
				origin: [0, 0, 5] as Vec3,
				omega: [0, 0, 0] as Vec3,
				basePositionPdf: 1,
			}),
			evaluateMixturePdf(guide, {
				kind: 'distant',
				origin: [0, 0, 5] as Vec3,
				omega: [0, 0, 1] as Vec3,
				basePositionPdf: -1,
			}),
			evaluateMixturePdf(guide, {
				kind: 'local',
				origin: [0, 0, 5] as Vec3,
				direction: [1, 1, 0] as Vec3,
				baseDirectionPdf: 1,
			}),
		];
		for (const issue of candidateIssues) {
			expect(issue.ok).toBe(false);
		}
	});
});

describe('WS6-correct launch guide · finite sun cones and sky grids', () => {
	it('samples a finite distant cone with the existing solid-angle density and round-trip PDF', () => {
		const guide = geometryGuide([UNIT_BOX]);
		const halfAngle = 0.4;
		const base = makeConeDistantBase([0, 0, 1], halfAngle, APERTURE);
		const pdfDirection = 1 / coneSolidAngle(halfAngle);
		const p = 1 / (Math.PI * APERTURE.radius * APERTURE.radius);
		const rng = makeRng(0xc0e3);
		const samples = 500;
		let targets = 0;
		for (let index = 0; index < samples; index++) {
			const result = sampleGuidedLaunch({ guide, uniforms: drawUniforms(rng), base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.deltaDirection).toBe(false);
			expect(result.deltaPosition).toBe(false);
			expect(result.pdfDirection).toBeCloseTo(pdfDirection, 12);
			expect(result.trace.basePdf).toBeCloseTo(p, 12);
			expect(conditionalProposalRatio(result.trace)).toBeLessThanOrEqual(4 + 1e-9);
			const omega = scale(result.direction, -1);
			const evaluated = evaluateMixturePdf(guide, {
				kind: 'distant',
				origin: result.origin,
				omega,
				basePositionPdf: result.trace.basePdf,
			});
			expect(evaluated.ok).toBe(true);
			if (evaluated.ok) expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
			if (result.trace.target === 0) {
				targets++;
				const eligible = distantEligibleLaunchFaces(guide.boxes[0]!, omega);
				expect(eligible.some((entry) => entry.slot === result.trace.face)).toBe(true);
			} else {
				expect(result.trace.target).toBe(-1);
			}
		}
		expect(targets / samples).toBeGreaterThan(0.65);
		expect(targets / samples).toBeLessThan(0.85);
	});

	it('never targets a face too edge-on for its projection to round trip', () => {
		// A flat sheet facing +z, lit at cosines down to 1e-11 as a finite sun can.
		const guide = geometryGuide([
			{ targetId: 'sheet', occurrencePath: 'occ/sheet', min: [0, 0, 1], max: [1, 1, 1] },
		]);
		const rng = makeRng(0x92a2);
		for (let exponent = 1; exponent <= 11; exponent++) {
			const c = 10 ** -exponent;
			const omega: Vec3 = [Math.sqrt((1 - c * c) / 2), Math.sqrt((1 - c * c) / 2), c];
			const base = makeConeDistantBase(omega, 1e-9, APERTURE);
			for (let index = 0; index < 64; index++) {
				const result = sampleGuidedLaunch({ guide, uniforms: drawUniforms(rng), base });
				expect(result.ok, `cosine ${c}`).toBe(true);
				if (!result.ok) continue;
				if (exponent >= 5) expect(result.trace.target).toBe(-1);
				const evaluated = evaluateMixturePdf(guide, {
					kind: 'distant',
					origin: result.origin,
					omega: scale(result.direction, -1),
					basePositionPdf: result.trace.basePdf,
				});
				expect(evaluated.ok && evaluated.mixturePdf).toBe(result.trace.mixturePdf);
			}
		}
	});

	it('samples a lat-long sky grid with a uniform floor and evaluable density', () => {
		const guide = geometryGuide([UNIT_BOX]);
		const base = makeSkyGridBase(APERTURE, 0.25);
		const p = 1 / (Math.PI * APERTURE.radius * APERTURE.radius);
		const rng = makeRng(0x5c1);
		const samples = 500;
		let targets = 0;
		for (let index = 0; index < samples; index++) {
			const result = sampleGuidedLaunch({ guide, uniforms: drawUniforms(rng), base });
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.deltaDirection).toBe(false);
			expect(result.pdfDirection).toBeGreaterThan(0);
			expect(Number.isFinite(result.pdfDirection)).toBe(true);
			expect(result.trace.basePdf).toBeCloseTo(p, 12);
			expect(conditionalProposalRatio(result.trace)).toBeLessThanOrEqual(4 + 1e-9);
			const omega = scale(result.direction, -1);
			const evaluated = evaluateMixturePdf(guide, {
				kind: 'distant',
				origin: result.origin,
				omega,
				basePositionPdf: result.trace.basePdf,
			});
			expect(evaluated.ok).toBe(true);
			if (evaluated.ok) expect(evaluated.mixturePdf).toBe(result.trace.mixturePdf);
			if (result.trace.target === 0) targets++;
			else expect(result.trace.target).toBe(-1);
		}
		expect(targets / samples).toBeGreaterThan(0.65);
		expect(targets / samples).toBeLessThan(0.85);
	});
});

describe('WS6-correct launch guide · discovery feedback evidence', () => {
	function discoveryRoot(
		overrides: Partial<DiscoveryRootRecord> & Pick<DiscoveryRootRecord, 'wave' | 'ordinal'>,
	): DiscoveryRootRecord {
		return {
			rootId: `root-${overrides.wave}-${overrides.ordinal}`,
			observations: [],
			targetBranch: false,
			target: -1,
			face: -1,
			bin: -1,
			mixtureWeight: 1,
			...overrides,
		};
	}

	function makeCollector(boxes: readonly LaunchBoxGeometry[] = [UNIT_BOX]) {
		const result = createDiscoveryEvidenceCollector({ boxes });
		if (!result.ok) throw new Error(`collector failed: ${result.issues[0]?.code}`);
		return result.value;
	}

	it('flags >=1/64 first-half quadrants, weights roots once by mixture weight, and accumulates across waves', () => {
		const collector = makeCollector();
		expect(collector.targets).toBe(1);
		expect(collector.faceCounts).toEqual([6]);
		const wave0: DiscoveryRootRecord[] = [
			discoveryRoot({
				wave: 0,
				ordinal: 2,
				observations: [
					{ quadrantId: 'qA', rankingScalar: 2 },
					{ quadrantId: 'qB', rankingScalar: 3 },
				],
				targetBranch: true,
				target: 0,
				face: 5,
				bin: 3,
				mixtureWeight: 0.5,
			}),
			discoveryRoot({
				wave: 0,
				ordinal: 0,
				observations: [
					{ quadrantId: 'qA', rankingScalar: 127 },
					{ quadrantId: 'qB', rankingScalar: 1 },
				],
				mixtureWeight: 99,
			}),
			discoveryRoot({ wave: 0, ordinal: 3, mixtureWeight: 50 }),
			discoveryRoot({ wave: 0, ordinal: 1 }),
		];
		const result0 = collector.addWave(wave0);
		expect(result0.ok).toBe(true);
		if (!result0.ok) return;
		expect(result0.diagnostic).toEqual({
			wave: 0,
			firstOrdinal: 0,
			count: 4,
			firstHalfCount: 2,
			secondHalfCount: 2,
			totalPositiveFirstHalf: 128,
			flaggedQuadrants: ['qA'],
			accumulatedRoots: 1,
			accumulatedWeightSum: 5.5,
		});
		const evidence0 = collector.getEvidence();
		expect(evidence0.length).toBe(1);
		expect(evidence0[0]!.length).toBe(6);
		expect(evidence0[0]![5]!.weights[3]).toBeCloseTo(5.5, 12);
		expect(evidence0[0]![5]!.rootSquaredSum).toBeCloseTo(30.25, 12);
		for (let slot = 0; slot < 6; slot++) {
			if (slot === 5) continue;
			expect(evidence0[0]![slot]!.weights.every((value) => value === 0)).toBe(true);
			expect(evidence0[0]![slot]!.rootSquaredSum).toBe(0);
		}
		for (let bin = 0; bin < 64; bin++) {
			if (bin === 3) continue;
			expect(evidence0[0]![5]!.weights[bin]).toBe(0);
		}

		const wave1 = [
			discoveryRoot({
				wave: 1,
				ordinal: 0,
				observations: [
					{ quadrantId: 'qA', rankingScalar: 0 },
					{ quadrantId: 'qB', rankingScalar: 0 },
				],
			}),
			discoveryRoot({
				wave: 1,
				ordinal: 1,
				observations: [
					{ quadrantId: 'qA', rankingScalar: 1 },
					{ quadrantId: 'qB', rankingScalar: 1 },
				],
				targetBranch: true,
				target: 0,
				face: 5,
				bin: 3,
				mixtureWeight: 2,
			}),
		];
		const result1 = collector.addWave(wave1);
		expect(result1.ok).toBe(true);
		if (result1.ok) {
			expect(result1.diagnostic.totalPositiveFirstHalf).toBe(0);
			expect(result1.diagnostic.flaggedQuadrants).toEqual([]);
			expect(result1.diagnostic.accumulatedRoots).toBe(1);
			expect(result1.diagnostic.accumulatedWeightSum).toBe(4);
		}
		const evidence1 = collector.getEvidence();
		expect(evidence1[0]![5]!.weights[3]).toBeCloseTo(9.5, 12);
		expect(evidence1[0]![5]!.rootSquaredSum).toBeCloseTo(46.25, 12);
		expect(collector.getDiagnostics().length).toBe(2);

		// Classification from this evidence has low ESS 9.5²/46.25 < 32 -> uniform fallback.
		const classified = classifyFaceBinTable(evidence1[0]![5]!.weights, evidence1[0]![5]!.rootSquaredSum);
		expect(classified.ok).toBe(true);
		if (classified.ok) {
			expect(classified.value.reason).toBe('low-ess');
			expect(classified.value.table.mode).toBe('uniform');
		}

		const beforeFailure = JSON.stringify(collector.getEvidence());
		const failures: [readonly DiscoveryRootRecord[], string][] = [
			[[], 'empty-discovery-wave'],
			[
				[
					discoveryRoot({ wave: 2, ordinal: 0 }),
					discoveryRoot({ wave: 3, ordinal: 1 }),
				],
				'mixed-discovery-waves',
			],
			[[discoveryRoot({ wave: 1, ordinal: 0 })], 'duplicate-discovery-wave'],
			[[discoveryRoot({ wave: 2, ordinal: 0 }), discoveryRoot({ wave: 2, ordinal: 2 })], 'noncontiguous-wave-ordinals'],
			[
				[
					discoveryRoot({
						wave: 2,
						ordinal: 0,
						observations: [{ quadrantId: 'q', rankingScalar: -1 }],
					}),
				],
				'invalid-ranking-scalar',
			],
			[
				[
					discoveryRoot({
						wave: 2,
						ordinal: 0,
						targetBranch: true,
						target: 0,
						face: 5,
						bin: 64,
					}),
				],
				'invalid-discovery-root',
			],
			[
				[
					discoveryRoot({
						wave: 2,
						ordinal: 0,
						targetBranch: true,
						target: 1,
						face: 5,
						bin: 0,
					}),
				],
				'invalid-discovery-root',
			],
			[
				[
					discoveryRoot({
						wave: 2,
						ordinal: 0,
						targetBranch: true,
						target: 0,
						face: 6,
						bin: 0,
					}),
				],
				'invalid-discovery-root',
			],
			[[discoveryRoot({ wave: 2, ordinal: 0, mixtureWeight: -1 })], 'invalid-mixture-weight'],
			[[discoveryRoot({ wave: 2, ordinal: 0, mixtureWeight: Number.POSITIVE_INFINITY })], 'invalid-mixture-weight'],
			[
				[
					discoveryRoot({
						wave: 2,
						ordinal: 0,
						observations: [{ quadrantId: '', rankingScalar: 1 }],
					}),
				],
				'invalid-discovery-observation',
			],
		];
		for (const [roots, expectedReason] of failures) {
			const failure = collector.addWave(roots);
			expect(failure.ok).toBe(false);
			if (!failure.ok) expect(failure.reason).toBe(expectedReason);
		}
		const nullRoot = collector.addWave([null as unknown as DiscoveryRootRecord]);
		expect(nullRoot.ok).toBe(false);
		if (!nullRoot.ok) expect(nullRoot.reason).toBe('invalid-discovery-root');
		expect(JSON.stringify(collector.getEvidence())).toBe(beforeFailure);
		expect(collector.getDiagnostics().length).toBe(2);

		// Out-of-order waves fail in a fresh collector without mutating later state.
		const ordered = makeCollector();
		expect(ordered.addWave([discoveryRoot({ wave: 1, ordinal: 0 })]).ok).toBe(true);
		const outOfOrder = ordered.addWave([discoveryRoot({ wave: 0, ordinal: 0 })]);
		expect(outOfOrder.ok).toBe(false);
		if (!outOfOrder.ok) expect(outOfOrder.reason).toBe('out-of-order-discovery-wave');

		const sealed = collector.seal();
		expect(sealed.ok).toBe(true);
		if (!sealed.ok) return;
		expect(collector.isSealed()).toBe(true);
		expect(sealed.value.evidence[0]![5]!.weights[3]).toBeCloseTo(9.5, 12);
		expect(sealed.value.diagnostics.length).toBe(2);
		expect(Object.isFrozen(sealed.value.evidence)).toBe(true);
		const afterSeal = collector.addWave([discoveryRoot({ wave: 2, ordinal: 0 })]);
		expect(afterSeal.ok).toBe(false);
		if (!afterSeal.ok) expect(afterSeal.reason).toBe('collector-sealed');
		const intervals = discoveryWaveIntervalsFromDiagnostics(collector.getDiagnostics());
		expect(intervals).toEqual([
			{ wave: 0, firstOrdinal: 0, count: 4 },
			{ wave: 1, firstOrdinal: 0, count: 2 },
		]);
		const provenance = frozenPilotProvenance({
			pilotKind: 'discovery',
			pilotMeasurementEpoch: 'pm',
			pilotDesignEpoch: 'pd',
			pilotRandomizationIds: ['pr'],
			discoveryWaveIntervals: intervals,
		});
		const frozen = createReceiverLaunchGuide({
			supportKey: 'support/v1',
			pilotKey: 'pilot-key',
			boxes: [UNIT_BOX],
			evidence: sealed.value.evidence,
			provenance,
		});
		expect(frozen.ok).toBe(true);
		if (frozen.ok) {
			expect(frozen.value.mode).toBe('receiver');
			expect(frozen.value.boxes[0]!.tables[5]!.mode).toBe('uniform');
			expect(validateLaunchGuide(frozen.value)).toEqual([]);
		}
	});

	it('freezes fitted tables from structured discovery roots and handles odd wave halves', () => {
		const collector = makeCollector();
		const roots: DiscoveryRootRecord[] = [];
		for (let ordinal = 0; ordinal < 33; ordinal++)
			roots.push(discoveryRoot({ wave: 0, ordinal }));
		for (let ordinal = 33; ordinal < 66; ordinal++)
			roots.push(
				discoveryRoot({
					wave: 0,
					ordinal,
					observations: [{ quadrantId: 'q', rankingScalar: 1 }],
					targetBranch: true,
					target: 0,
					face: 5,
					bin: 7,
					mixtureWeight: 1,
				}),
			);
		const result = collector.addWave(roots);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.diagnostic.firstHalfCount).toBe(33);
			expect(result.diagnostic.secondHalfCount).toBe(33);
			expect(result.diagnostic.totalPositiveFirstHalf).toBe(0);
			expect(result.diagnostic.flaggedQuadrants).toEqual([]);
			expect(result.diagnostic.accumulatedRoots).toBe(33);
			expect(result.diagnostic.accumulatedWeightSum).toBe(33);
		}
		const sealed = collector.seal();
		expect(sealed.ok).toBe(true);
		if (!sealed.ok) return;
		const evidence = sealed.value.evidence[0]![5]!;
		expect(evidence.weights[7]).toBe(33);
		expect(evidence.rootSquaredSum).toBe(33);
		const classified = classifyFaceBinTable(evidence.weights, evidence.rootSquaredSum);
		expect(classified.ok).toBe(true);
		if (classified.ok) {
			expect(classified.value.regime).toBe('fitted');
			expect(classified.value.ess).toBe(33);
			const table = classified.value.table;
			expect(table.cdf[8]! - table.cdf[7]!).toBeCloseTo(65 / 128, 14);
			for (let bin = 0; bin < 64; bin++) {
				if (bin === 7) continue;
				expect(table.cdf[bin + 1]! - table.cdf[bin]!).toBeCloseTo(1 / 128, 14);
			}
		}
		const frozen = receiverGuide(
			[UNIT_BOX],
			sealed.value.evidence,
		);
		expect(frozen.boxes[0]!.tables[5]!.mode).toBe('fitted');
		expect(validateLaunchGuide(frozen)).toEqual([]);

		const odd = makeCollector();
		const oddResult = odd.addWave([
			discoveryRoot({
				wave: 0,
				ordinal: 0,
				observations: [{ quadrantId: 'qA', rankingScalar: 10 }],
			}),
			discoveryRoot({
				wave: 0,
				ordinal: 1,
				observations: [{ quadrantId: 'qA', rankingScalar: 1 }],
				targetBranch: true,
				target: 0,
				face: 5,
				bin: 1,
				mixtureWeight: 2,
			}),
			discoveryRoot({
				wave: 0,
				ordinal: 2,
				observations: [{ quadrantId: 'qA', rankingScalar: 1 }],
				targetBranch: true,
				target: 0,
				face: 5,
				bin: 1,
				mixtureWeight: 2,
			}),
		]);
		expect(oddResult.ok).toBe(true);
		if (oddResult.ok) {
			expect(oddResult.diagnostic.firstHalfCount).toBe(1);
			expect(oddResult.diagnostic.secondHalfCount).toBe(2);
			expect(oddResult.diagnostic.flaggedQuadrants).toEqual(['qA']);
			expect(oddResult.diagnostic.accumulatedRoots).toBe(2);
			expect(oddResult.diagnostic.accumulatedWeightSum).toBe(16);
		}
		const oddEvidence = odd.getEvidence()[0]![5]!;
		expect(oddEvidence.weights[1]).toBe(16);
		expect(oddEvidence.rootSquaredSum).toBe(128);
	});

	it('orders boxes canonically, aligns evidence with sorted occurrences and rejects invalid inputs', () => {
		const unsortedBoxes: LaunchBoxGeometry[] = [
			{ targetId: 'b', occurrencePath: 'occ/b', min: [2, 0, 0], max: [3, 1, 1] },
			{ targetId: 'a', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
		];
		const collector = makeCollector(unsortedBoxes);
		expect(collector.boxes.map((entry) => entry.occurrencePath)).toEqual(['occ/a', 'occ/b']);
		expect(collector.faceCounts).toEqual([6, 6]);
		const roots: DiscoveryRootRecord[] = [];
		for (let ordinal = 0; ordinal < 33; ordinal++) roots.push(discoveryRoot({ wave: 0, ordinal }));
		for (let ordinal = 33; ordinal < 66; ordinal++) {
			roots.push(
				discoveryRoot({
					wave: 0,
					ordinal,
					observations: [{ quadrantId: 'q', rankingScalar: 1 }],
					targetBranch: true,
					target: 1,
					face: 5,
					bin: 2,
					mixtureWeight: 1,
				}),
			);
		}
		expect(collector.addWave(roots).ok).toBe(true);
		const sealed = collector.seal();
		expect(sealed.ok).toBe(true);
		if (!sealed.ok) return;
		const guide = receiverGuide(unsortedBoxes, sealed.value.evidence);
		expect(guide.boxes.map((box) => box.occurrencePath)).toEqual(['occ/a', 'occ/b']);
		expect(guide.boxes[0]!.tables[5]!.mode).toBe('uniform');
		expect(guide.boxes[1]!.tables[5]!.mode).toBe('fitted');
		const cdf = guide.boxes[1]!.tables[5]!.cdf;
		expect(cdf[3]! - cdf[2]!).toBeCloseTo(65 / 128, 14);

		const empty = createDiscoveryEvidenceCollector({ boxes: [] });
		expect(empty.ok).toBe(false);
		if (!empty.ok) expect(empty.issues[0]!.code).toBe('empty-discovery-targets');
		const duplicate = createDiscoveryEvidenceCollector({
			boxes: [
				{ targetId: 'a', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
				{ targetId: 'b', occurrencePath: 'occ/a', min: [0, 0, 0], max: [1, 1, 1] },
			],
		});
		expect(duplicate.ok).toBe(false);
		if (!duplicate.ok) expect(duplicate.issues[0]!.code).toBe('duplicate-occurrence-path');
		const degenerate = createDiscoveryEvidenceCollector({
			boxes: [{ targetId: 'line', occurrencePath: 'occ/line', min: [0, 0, 0], max: [1, 0, 0] }],
		});
		expect(degenerate.ok).toBe(false);
	});
});

describe('WS6-correct launch guide · bounded work and cursors', () => {
	it('accounts exact reservation bytes and refuses construction before allocating tables', () => {
		expect(estimateLaunchGuideReservationBytes({ targets: 0 })).toEqual({
			persistentBytes: 0,
			transientBytes: 0,
			baseQuadrantBytes: 0,
			totalPeakBytes: 0,
		});
		expect(estimateLaunchGuideReservationBytes({ targets: 1 })).toEqual({
			persistentBytes: 52 + 3120,
			transientBytes: 3120,
			baseQuadrantBytes: 0,
			totalPeakBytes: 52 + 3120 + 3120,
		});
		expect(
			estimateLaunchGuideReservationBytes({ targets: 6004, baseQuadrants: 16, activeTrainingSources: 1 }),
		).toEqual({
			persistentBytes: 19044688,
			transientBytes: 18732608,
			baseQuadrantBytes: 128,
			totalPeakBytes: 37777296,
		});
		expect(() => estimateLaunchGuideReservationBytes({ targets: -1 })).toThrow(RangeError);
		expect(() => estimateLaunchGuideReservationBytes({ targets: 1.5 })).toThrow(RangeError);
		expect(() => estimateLaunchGuideReservationBytes({ targets: 1, baseQuadrants: -1 })).toThrow(RangeError);
		expect(() => estimateLaunchGuideReservationBytes({ targets: 1, activeTrainingSources: -1 })).toThrow(
			RangeError,
		);
		expect(LAUNCH_GUIDE_SHARED_BOUNDS_BYTES_PER_TARGET).toBe(52);
		expect(LAUNCH_GUIDE_FACE_TABLE_BYTES_PER_TARGET).toBe(3120);

		const refused = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: 6291 },
		});
		expect(refused.ok).toBe(false);
		if (!refused.ok) {
			expect(refused.issues[0]!.code).toBe('insufficient-guide-capacity');
			expect(refused.issues[0]!.message).toContain('6292');
		}
		const accepted = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: 6292 },
		});
		expect(accepted.ok).toBe(true);
		const persistentOnlyRefused = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: 3171, includeTransient: false },
		});
		expect(persistentOnlyRefused.ok).toBe(false);
		const persistentOnly = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: 3172, includeTransient: false },
		});
		expect(persistentOnly.ok).toBe(true);
		const quadrantsRefused = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: 6419, baseQuadrants: 16, activeTrainingSources: 1 },
		});
		expect(quadrantsRefused.ok).toBe(false);
		const quadrantsAccepted = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: 6420, baseQuadrants: 16, activeTrainingSources: 1 },
		});
		expect(quadrantsAccepted.ok).toBe(true);
		const badReservation = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: -1 },
		});
		expect(badReservation.ok).toBe(false);
		if (!badReservation.ok) expect(badReservation.issues[0]!.code).toBe('invalid-reservation');
		const badReservationCounts = createGeometryLaunchGuide({
			supportKey: 's',
			boxes: [UNIT_BOX],
			reservation: { availableBytes: 100000, baseQuadrants: 1.5 },
		});
		expect(badReservationCounts.ok).toBe(false);

		const sheet = geometryGuide([
			{ targetId: 'sheet', occurrencePath: 'occ/sheet', min: [0, 0, 1], max: [1, 1, 1] },
		]);
		expect(launchGuidePayloadBytes(sheet)).toEqual({
			cdfBytes: 2 * 65 * 8,
			sharedBoundsBytes: 52,
			totalPayloadBytes: 2 * 65 * 8 + 52,
		});
		const two = geometryGuide([
			UNIT_BOX,
			{ targetId: 'box-b', occurrencePath: 'occ/b', min: [2, 0, 0], max: [3, 1, 1] },
		]);
		expect(launchGuidePayloadBytes(two)).toEqual({
			cdfBytes: 12 * 65 * 8,
			sharedBoundsBytes: 104,
			totalPayloadBytes: 12 * 65 * 8 + 104,
		});
	});

	it('freezes fitted tables in 64-bin row slices and carries the partial CDF sum', () => {
		const weights = new Array<number>(64).fill(0);
		weights[0] = 8;
		weights[9] = 2;
		const fullResult = freezeFaceBinTable(weights, 100 / 32);
		expect(fullResult.ok).toBe(true);
		if (!fullResult.ok) return;
		const fullTable = fullResult.value;
		const init = createFaceTableFreezeCursor(weights, 100 / 32);
		expect(init.ok).toBe(true);
		if (!init.ok) return;
		const cursor = init.cursor;
		expect(cursor.totalBins).toBe(64);
		expect(cursor.nextBin).toBe(0);
		expect(cursor.partialSum).toBe(0);
		const first = cursor.step(10);
		expect(first.done).toBe(false);
		if (!first.done) {
			expect(first.nextBin).toBe(10);
			expect(first.partialSum).toBe(fullTable.cdf[10]);
		}
		let nonDoneSteps = 1;
		let step = cursor.step(10);
		while (!step.done) {
			nonDoneSteps++;
			expect(step.nextBin).toBeGreaterThan(10);
			step = cursor.step(10);
		}
		expect(nonDoneSteps).toBe(6);
		expect(step.done).toBe(true);
		if (step.done) {
			expect(step.decision.regime).toBe('fitted');
			expect(step.decision.table.cdf).toEqual(fullTable.cdf);
			expect(step.decision.ess).toBeCloseTo(32, 12);
		}
		const again = cursor.step(10);
		expect(again.done).toBe(true);
		if (again.done) expect(again.decision.table.cdf).toEqual(fullTable.cdf);

		const tiny = createFaceTableFreezeCursor(weights, 100 / 32);
		expect(tiny.ok).toBe(true);
		if (tiny.ok) {
			const s1 = tiny.cursor.step(1);
			expect(s1.done).toBe(false);
			if (!s1.done) expect(s1.nextBin).toBe(1);
			const rest = tiny.cursor.step(1000);
			expect(rest.done).toBe(true);
			if (rest.done) expect(rest.decision.table.cdf).toEqual(fullTable.cdf);
		}
		const uniformInit = createFaceTableFreezeCursor(new Array<number>(64).fill(0), 0);
		expect(uniformInit.ok).toBe(true);
		if (uniformInit.ok) {
			expect(uniformInit.cursor.nextBin).toBe(64);
			const uniformStep = uniformInit.cursor.step(1);
			expect(uniformStep.done).toBe(true);
			if (uniformStep.done) {
				expect(uniformStep.decision.regime).toBe('uniform');
				expect(uniformStep.decision.table.cdf).toEqual(uniformFaceBinTable().cdf);
			}
		}
		const invalid = createFaceTableFreezeCursor([1, 2, 3], 1);
		expect(invalid.ok).toBe(false);
	});

	it('scans mixture boxes with at most 32 boxes per step and matches one-shot parity', () => {
		const boxes: LaunchBoxGeometry[] = Array.from({ length: 70 }, (_, index) => ({
			targetId: `box-${index}`,
			occurrencePath: `occ/${String(index).padStart(3, '0')}`,
			min: [0, 0, 0],
			max: [1, 1, 1],
		}));
		const guide = geometryGuide(boxes);
		const p = 1 / (Math.PI * 16);
		const candidate = {
			kind: 'distant' as const,
			origin: [0.5, 0.5, 5.5] as Vec3,
			omega: [0, 0, 1] as Vec3,
			basePositionPdf: p,
		};
		const full = evaluateMixturePdf(guide, candidate);
		expect(full.ok).toBe(true);
		if (!full.ok) return;
		expect(full.boxDensities.length).toBe(70);
		for (const density of full.boxDensities) expect(density).toBeCloseTo(1, 12);
		expect(full.mixturePdf).toBeCloseTo(p / 4 + 0.75, 12);
		const init = createMixtureEvaluationCursor(guide, candidate);
		expect(init.ok).toBe(true);
		if (!init.ok) return;
		const cursor = init.cursor;
		expect(cursor.totalBoxes).toBe(70);
		expect(cursor.nextBox).toBe(0);
		expect(cursor.partialSum).toBeCloseTo(p * 0.25, 14);
		const s1 = cursor.step(1);
		expect(s1.done).toBe(false);
		if (!s1.done) {
			expect(s1.nextBox).toBe(1);
			expect(s1.partialSum).toBeCloseTo(p * 0.25 + (0.75 / 70) * 1, 14);
		}
		const s2 = cursor.step(1000);
		expect(s2.done).toBe(false);
		if (!s2.done) {
			expect(s2.nextBox).toBe(33);
			expect(s2.partialSum).toBeCloseTo(p * 0.25 + (0.75 / 70) * 33, 14);
		}
		const s3 = cursor.step(32);
		expect(s3.done).toBe(false);
		if (!s3.done) {
			expect(s3.nextBox).toBe(65);
			expect(cursor.nextBox).toBe(65);
		}
		const s4 = cursor.step(32);
		expect(s4.done).toBe(true);
		if (s4.done && s4.result.ok) {
			expect(s4.result.mixturePdf).toBe(full.mixturePdf);
			expect(s4.result.basePdf).toBe(full.basePdf);
			expect(s4.result.boxDensities).toEqual(full.boxDensities);
		}
		const s5 = cursor.step(32);
		expect(s5.done).toBe(true);
		if (s4.done && s5.done) expect(Object.is(s4.result, s5.result)).toBe(true);

		const zeroStepInit = createMixtureEvaluationCursor(guide, candidate);
		expect(zeroStepInit.ok).toBe(true);
		if (zeroStepInit.ok) {
			const z = zeroStepInit.cursor.step(0);
			expect(z.done).toBe(false);
			if (!z.done) expect(z.nextBox).toBe(1);
		}
		const invalidGuide = JSON.parse(JSON.stringify(guide)) as LaunchGuide;
		const refused = createMixtureEvaluationCursor(invalidGuide, candidate);
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe('unregistered-guide');
	});

	it('carries the selected target, uniforms and partial PDF sum in the guided launch cursor', () => {
		const boxes: LaunchBoxGeometry[] = Array.from({ length: 70 }, (_, index) => ({
			targetId: `box-${index}`,
			occurrencePath: `occ/${String(index).padStart(3, '0')}`,
			min: [0, 0, 0],
			max: [1, 1, 1],
		}));
		const guide = geometryGuide(boxes);
		const base = makeFixedOmegaDistantBase([0, 0, 1], APERTURE, { deltaDirection: true });
		const p = 1 / (Math.PI * APERTURE.radius * APERTURE.radius);
		const uniforms = uniformsWith({ fallback: 0.5 });
		const oneShot = sampleGuidedLaunch({ guide, uniforms, base });
		expect(oneShot.ok).toBe(true);
		if (!oneShot.ok) return;
		expect(oneShot.trace.target).toBe(23);
		expect(oneShot.trace.face).toBe(5);
		const expectedDraw = drawLaunchFaceCoordinates(guide.boxes[23]!.tables[5]!, uniforms.pos1, uniforms.pos2);
		expect(expectedDraw.ok).toBe(true);
		if (expectedDraw.ok) expect(oneShot.trace.bin).toBe(expectedDraw.value.bin);
		expect(oneShot.trace.mixturePdf).toBeCloseTo(p / 4 + 0.75, 10);
		const init = createGuidedLaunchCursor({ guide, uniforms, base });
		expect(init.ok).toBe(true);
		if (!init.ok) return;
		const cursor = init.cursor;
		expect(cursor.totalBoxes).toBe(70);
		expect(cursor.selected).toEqual({
			target: oneShot.trace.target,
			face: oneShot.trace.face,
			bin: oneShot.trace.bin,
		});
		expect(cursor.uniforms).toEqual(uniforms);
		expect(Object.isFrozen(cursor.uniforms)).toBe(true);
		const s1 = cursor.step(1);
		expect(s1.done).toBe(false);
		if (!s1.done) {
			expect(s1.nextBox).toBe(1);
			expect(s1.partialSum).toBeCloseTo(p / 4 + (0.75 / 70) * 1, 14);
		}
		const s2 = cursor.step(1000);
		expect(s2.done).toBe(false);
		if (!s2.done) expect(s2.nextBox).toBe(33);
		const s3 = cursor.step(32);
		expect(s3.done).toBe(false);
		if (!s3.done) expect(s3.nextBox).toBe(65);
		const s4 = cursor.step(32);
		expect(s4.done).toBe(true);
		if (s4.done) {
			expect(s4.result.ok).toBe(true);
			if (s4.result.ok) {
				expect(s4.result.trace).toEqual(oneShot.trace);
				expect(Object.is(s4.result.pdfPosition, oneShot.pdfPosition)).toBe(true);
				expect(Object.is(s4.result.pdfDirection, oneShot.pdfDirection)).toBe(true);
				expect(s4.result.deltaPosition).toBe(oneShot.deltaPosition);
				expect(s4.result.deltaDirection).toBe(oneShot.deltaDirection);
				for (let axis = 0; axis < 3; axis++) {
					expect(Object.is(s4.result.origin[axis], oneShot.origin[axis])).toBe(true);
					expect(Object.is(s4.result.direction[axis], oneShot.direction[axis])).toBe(true);
				}
			}
		}
		const again = cursor.step(32);
		expect(again.done).toBe(true);
		if (s4.done && again.done) expect(Object.is(s4.result, again.result)).toBe(true);

		// One-box slices replay the exact same draw and arithmetic.
		const sliceInit = createGuidedLaunchCursor({ guide, uniforms, base });
		expect(sliceInit.ok).toBe(true);
		if (sliceInit.ok) {
			let sliceStep = sliceInit.cursor.step(1);
			while (!sliceStep.done) sliceStep = sliceInit.cursor.step(1);
			if (sliceStep.done) {
				expect(sliceStep.result.ok).toBe(true);
				if (sliceStep.result.ok) {
					expect(sliceStep.result.trace).toEqual(oneShot.trace);
					for (let axis = 0; axis < 3; axis++) {
						expect(Object.is(sliceStep.result.origin[axis], oneShot.origin[axis])).toBe(true);
						expect(Object.is(sliceStep.result.direction[axis], oneShot.direction[axis])).toBe(true);
					}
				}
			}
		}

		// The cursor snapshots uniforms instead of retaining the caller object.
		const sourceUniforms: GuidedLaunchUniforms = { ...uniforms };
		const copiedInit = createGuidedLaunchCursor({ guide, uniforms: sourceUniforms, base });
		expect(copiedInit.ok).toBe(true);
		if (copiedInit.ok) {
			(sourceUniforms as unknown as { pos1: number }).pos1 = 0;
			expect(copiedInit.cursor.uniforms.pos1).toBe(uniforms.pos1);
		}

		// Base-branch cursors carry the same metadata with target -1.
		const baseUniforms = uniformsWith({ fallback: 0.1 });
		const baseResult = sampleGuidedLaunch({ guide, uniforms: baseUniforms, base });
		expect(baseResult.ok).toBe(true);
		if (baseResult.ok) {
			expect(baseResult.trace.target).toBe(-1);
			expect(baseResult.trace.face).toBe(-1);
			expect(baseResult.trace.bin).toBe(-1);
			const baseCursorInit = createGuidedLaunchCursor({ guide, uniforms: baseUniforms, base });
			expect(baseCursorInit.ok).toBe(true);
			if (baseCursorInit.ok) {
				expect(baseCursorInit.cursor.selected).toEqual({ target: -1, face: -1, bin: -1 });
				let step = baseCursorInit.cursor.step(32);
				while (!step.done) step = baseCursorInit.cursor.step(32);
				if (step.done && step.result.ok) {
					expect(step.result.trace).toEqual(baseResult.trace);
				}
			}
		}

		const unregisteredGuide = JSON.parse(JSON.stringify(guide)) as LaunchGuide;
		const refused = createGuidedLaunchCursor({ guide: unregisteredGuide, uniforms, base });
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe('unregistered-guide');
	});
});

describe('WS6-correct launch guide · unified freezer and score scaling', () => {
	it('freezes geometry and receiver guides through one entry and exposes conditional p/q scaling', () => {
		const geometry = freezeLaunchGuide({
			mode: 'geometry',
			targets: [UNIT_BOX],
			supportKey: 'support/v1',
			provenance: { kind: 'analytic-fixed' },
		});
		expect(geometry.ok).toBe(true);
		if (geometry.ok) {
			expect(geometry.value.mode).toBe('geometry');
			expect(validateLaunchGuide(geometry.value)).toEqual([]);
		}
		const weights = new Array<number>(64).fill(0);
		weights[0] = 8;
		weights[9] = 2;
		const evidence = evidenceForFaces([UNIT_BOX], [
			{ faceSlot: 5, weights, rootSquaredSum: 100 / 32 },
		]);
		const receiver = freezeLaunchGuide({
			mode: 'receiver',
			targets: [UNIT_BOX],
			supportKey: 'support/v1',
			provenance: FROZEN_PROVENANCE,
			fittedEvidence: evidence,
		});
		expect(receiver.ok).toBe(true);
		if (receiver.ok) {
			expect(receiver.value.mode).toBe('receiver');
			expect(typeof receiver.value.pilotKey).toBe('string');
			expect((receiver.value.pilotKey ?? '').length).toBeGreaterThan(0);
			expect(receiver.value.boxes[0]!.tables[5]!.mode).toBe('fitted');
			expect(validateLaunchGuide(receiver.value)).toEqual([]);
			expect(validateLaunchGuideProvenance(receiver.value, DISJOINT_ESTIMATION)).toEqual([]);
		}
		const badMode = freezeLaunchGuide({
			mode: 'other' as unknown as 'geometry',
			targets: [UNIT_BOX],
			supportKey: 'support/v1',
			provenance: { kind: 'analytic-fixed' },
		});
		expect(badMode.ok).toBe(false);
		const noEvidence = freezeLaunchGuide({
			mode: 'receiver',
			targets: [UNIT_BOX],
			supportKey: 'support/v1',
			provenance: FROZEN_PROVENANCE,
		});
		expect(noEvidence.ok).toBe(false);
		expect(guidedScoreScale({ basePdf: 1, mixturePdf: 2 })).toBe(0.5);
		expect(guidedScoreScale({ basePdf: 0, mixturePdf: 2 })).toBe(0);
		expect(Number.isNaN(guidedScoreScale({ basePdf: 1, mixturePdf: 0 }))).toBe(true);
	});
});
