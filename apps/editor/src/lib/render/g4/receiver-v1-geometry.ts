/**
 * G4 Stage 2c · B3 V1 geometry integration.
 *
 * Builds receiver mesh ownership, barrier grouping and coverage directly from
 * real V1 `OpticalScene` geometry:
 * - opaque receiving sides become planar chart cells via `occurrencePatches`,
 * - closed solids cut contacts through `contactSplit` (exposed surface only),
 * - alpha-cutout materials use bounded quadrature over the real V1 coverage
 *   predicate (`opacityAt` / `readCoverage`),
 * - mirrored instances keep determinant/winding parity in their chart frame,
 *   barrier group and component so front/back side isolation cannot leak.
 *
 * Chart seams remain identity-only: no cross-chart seam is proved by default,
 * and a non-identity transform is rejected.
 */
import type { Vec3 } from '../atmosphere/types';
import { contactSplit, solidOf, touchingSolids, type Solid } from '../diffuse/contact';
import { occurrencePatches, type PatchGeometry } from '../diffuse/patches';
import { opacityAt } from '../optics/hit';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { OpticalMaterial } from '../optics/types';
import { encodeCanonicalTuple, freezeContract, issue, type ValidationIssue } from './contract';
import { polygonArea, type Point2, type Polygon2 } from './chart-geometry';
import {
	createReceiverMesh,
	type CoverageQuadrantClass,
	type ReceiverBounds,
	type ReceiverLeafSpec,
	type ReceiverMesh,
	type ReceiverSeamProof,
} from './receiver-coverage';

export const V1_SEAM_POLICY = 'identity-only' as const;

export type V1ReceiverGeometryOptions = {
	readonly scene: OpticalScene;
	readonly partitionGeneration: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	/** Patch grid edge in metres (default 0.5 m). */
	readonly patchSizeM?: number;
	readonly occurrencePaths?: readonly string[];
	readonly maxQuadratureDepth?: number;
};

export type V1OccurrenceGeometrySummary = {
	readonly path: string;
	readonly parity: 1 | -1;
	readonly determinantSign: 1 | -1;
	readonly sides: readonly ('front' | 'back')[];
	readonly patchCount: number;
	readonly contactCutCount: number;
	readonly alphaMaskedCellCount: number;
	readonly coveredAreaM2: number;
	readonly barrierGroups: readonly string[];
};

export type V1ReceiverGeometryResult =
	| {
			readonly ok: true;
			readonly mesh: ReceiverMesh;
			readonly occurrences: readonly V1OccurrenceGeometrySummary[];
			readonly solids: readonly string[];
			readonly seamPolicy: typeof V1_SEAM_POLICY;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function sub(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v: Vec3): Vec3 {
	const length = Math.hypot(v[0], v[1], v[2]);
	if (!(length > 0)) return [0, 0, 1];
	return [v[0] / length, v[1] / length, v[2] / length];
}

function addScaled(origin: Vec3, a: Vec3, sa: number, b: Vec3, sb: number): Vec3 {
	return [
		origin[0] + a[0] * sa + b[0] * sb,
		origin[1] + a[1] * sa + b[1] * sb,
		origin[2] + a[2] * sa + b[2] * sb,
	];
}

function pointInTriangle2D(p: Point2, a: Point2, b: Point2, c: Point2): boolean {
	const d1 = (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1]);
	const d2 = (p[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (p[1] - c[1]);
	const d3 = (p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1]);
	const hasNeg = d1 < -1e-12 || d2 < -1e-12 || d3 < -1e-12;
	const hasPos = d1 > 1e-12 || d2 > 1e-12 || d3 > 1e-12;
	return !(hasNeg && hasPos);
}

function signedArea2D(points: readonly Point2[]): number {
	let sum = 0;
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return sum / 2;
}

function ensureCcw(points: readonly Point2[]): Polygon2 {
	return signedArea2D(points) < 0 ? [...points].reverse() : [...points];
}

type ChartFrame = {
	readonly origin: Vec3;
	readonly uAxis: Vec3;
	readonly vAxis: Vec3;
	readonly normal: Vec3;
	readonly parity: 1 | -1;
};

function chartFrame(piece: PatchGeometry, parity: 1 | -1): ChartFrame {
	const normal = normalize(piece.normal);
	const reference: Vec3 = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
	let uAxis = normalize(cross(normal, reference));
	if (parity === -1) uAxis = [-uAxis[0], -uAxis[1], -uAxis[2]];
	const vAxis = normalize(cross(normal, uAxis));
	return { origin: piece.centroid, uAxis, vAxis, normal, parity };
}

function projectPoint(frame: ChartFrame, world: Vec3): Point2 {
	const delta = sub(world, frame.origin);
	return [dot(delta, frame.uAxis), dot(delta, frame.vAxis)];
}

function unprojectPoint(frame: ChartFrame, point: Point2): Vec3 {
	return addScaled(frame.origin, frame.uAxis, point[0], frame.vAxis, point[1]);
}

function projectedTriangles(
	piece: PatchGeometry,
	frame: ChartFrame,
): { readonly polygons: Polygon2[]; readonly area: number; readonly bounds: ReceiverBounds } {
	const polygons: Polygon2[] = [];
	let area = 0;
	let uMin = Number.POSITIVE_INFINITY;
	let uMax = Number.NEGATIVE_INFINITY;
	let vMin = Number.POSITIVE_INFINITY;
	let vMax = Number.NEGATIVE_INFINITY;
	const triangleCount = Math.floor(piece.triangles.length / 9);
	for (let t = 0; t < triangleCount; t++) {
		const points: Point2[] = [];
		for (let corner = 0; corner < 3; corner++) {
			const offset = t * 9 + corner * 3;
			const world: Vec3 = [
				piece.triangles[offset]!,
				piece.triangles[offset + 1]!,
				piece.triangles[offset + 2]!,
			];
			const p = projectPoint(frame, world);
			points.push(p);
			uMin = Math.min(uMin, p[0]);
			uMax = Math.max(uMax, p[0]);
			vMin = Math.min(vMin, p[1]);
			vMax = Math.max(vMax, p[1]);
		}
		const triangleArea = Math.abs(signedArea2D(points));
		if (!(triangleArea > 1e-14)) continue;
		polygons.push(ensureCcw(points));
		area += triangleArea;
	}
	return {
		polygons,
		area,
		bounds: { uMin, uMax, vMin, vMax },
	};
}

function findOriginalTriangle(
	occurrence: BuiltOccurrence,
	materialIndex: number,
	worldPoint: Vec3,
): { readonly ids: [number, number, number]; readonly weights: [number, number, number] } | null {
	const data = occurrence.mesh.data;
	const position = data.position;
	const world = occurrence.world;
	const transform = (vertexId: number): Vec3 => {
		const x = position[vertexId * 3]!;
		const y = position[vertexId * 3 + 1]!;
		const z = position[vertexId * 3 + 2]!;
		const e = world.elements;
		return [
			e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
			e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
			e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
		];
	};
	for (const { range, primitive } of occurrence.mesh.ranges) {
		if (range.materialIndex !== materialIndex) continue;
		const indices = primitive.indices;
		for (let i = 0; i + 2 < indices.length; i += 3) {
			const ids: [number, number, number] = [indices[i]!, indices[i + 1]!, indices[i + 2]!];
			const a = transform(ids[0]);
			const b = transform(ids[1]);
			const c = transform(ids[2]);
			const v0 = sub(b, a);
			const v1 = sub(c, a);
			const v2 = sub(worldPoint, a);
			const d00 = dot(v0, v0);
			const d01 = dot(v0, v1);
			const d11 = dot(v1, v1);
			const d20 = dot(v2, v0);
			const d21 = dot(v2, v1);
			const denom = d00 * d11 - d01 * d01;
			if (!(Math.abs(denom) > 1e-20)) continue;
			const v = (d11 * d20 - d01 * d21) / denom;
			const w = (d00 * d21 - d01 * d20) / denom;
			const u = 1 - v - w;
			if (u >= -1e-7 && v >= -1e-7 && w >= -1e-7) return { ids, weights: [u, v, w] };
		}
	}
	return null;
}

function coverageAtWorld(
	occurrence: BuiltOccurrence,
	material: OpticalMaterial,
	materialIndex: number,
	worldPoint: Vec3,
): boolean | null {
	const triangle = findOriginalTriangle(occurrence, materialIndex, worldPoint);
	if (!triangle) return false;
	const opacity = opacityAt(
		material,
		occurrence.mesh.data.attributes,
		triangle.ids,
		triangle.weights,
	);
	if (opacity === null) return false;
	if (typeof opacity === 'number') return opacity > 0;
	return null;
}

function classifyAlphaRect(
	rect: ReceiverBounds,
	frame: ChartFrame,
	triangles: readonly Polygon2[],
	occurrence: BuiltOccurrence,
	material: OpticalMaterial,
	materialIndex: number,
): CoverageQuadrantClass {
	const samples: Point2[] = [
		[rect.uMin, rect.vMin],
		[rect.uMax, rect.vMin],
		[rect.uMin, rect.vMax],
		[rect.uMax, rect.vMax],
		[(rect.uMin + rect.uMax) / 2, (rect.vMin + rect.vMax) / 2],
		[(rect.uMin + rect.uMax) / 2, rect.vMin],
		[(rect.uMin + rect.uMax) / 2, rect.vMax],
		[rect.uMin, (rect.vMin + rect.vMax) / 2],
		[rect.uMax, (rect.vMin + rect.vMax) / 2],
	];
	let insideCount = 0;
	let outsideCount = 0;
	for (const sample of samples) {
		const inGeometry = triangles.some((triangle) =>
			pointInTriangle2D(sample, triangle[0]!, triangle[1]!, triangle[2]!),
		);
		if (!inGeometry) {
			outsideCount += 1;
			continue;
		}
		const covered = coverageAtWorld(
			occurrence,
			material,
			materialIndex,
			unprojectPoint(frame, sample),
		);
		if (covered === true) insideCount += 1;
		else if (covered === false) outsideCount += 1;
		else return 'mixed';
	}
	if (insideCount === samples.length) return 'inside';
	if (outsideCount === samples.length) return 'outside';
	return 'mixed';
}

function measureQuadrature(
	rect: ReceiverBounds,
	classify: (rect: ReceiverBounds) => CoverageQuadrantClass,
	maxDepth: number,
	depth = 0,
	accum = { inside: 0, unresolved: 0 },
): { readonly coveredAreaM2: number; readonly errorM2: number } {
	const classification = classify(rect);
	const area = (rect.uMax - rect.uMin) * (rect.vMax - rect.vMin);
	if (classification === 'inside') {
		accum.inside += area;
	} else if (classification === 'mixed') {
		if (depth >= maxDepth) {
			accum.unresolved += area;
		} else {
			const uMid = (rect.uMin + rect.uMax) / 2;
			const vMid = (rect.vMin + rect.vMax) / 2;
			measureQuadrature(
				{ uMin: rect.uMin, uMax: uMid, vMin: rect.vMin, vMax: vMid },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
			measureQuadrature(
				{ uMin: uMid, uMax: rect.uMax, vMin: rect.vMin, vMax: vMid },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
			measureQuadrature(
				{ uMin: rect.uMin, uMax: uMid, vMin: vMid, vMax: rect.vMax },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
			measureQuadrature(
				{ uMin: uMid, uMax: rect.uMax, vMin: vMid, vMax: rect.vMax },
				classify,
				maxDepth,
				depth + 1,
				accum,
			);
		}
	}
	return {
		coveredAreaM2: accum.inside + 0.5 * accum.unresolved,
		errorM2: 0.5 * accum.unresolved,
	};
}

export function validateV1SeamProofs(proofs: readonly ReceiverSeamProof[]): {
	readonly ok: boolean;
	readonly issues: readonly ValidationIssue[];
} {
	const issues: ValidationIssue[] = [];
	proofs.forEach((proof, index) => {
		const base = `$.provedSeams[${index}]`;
		if (proof.frameTransport !== 'identity')
			issues.push(
				issue(
					`${base}.frameTransport`,
					'invalid-frame-transport',
					'V1 receiver seams are identity-only; non-identity transforms are rejected.',
				),
			);
		if (proof.continuousSupport !== true)
			issues.push(
				issue(
					`${base}.continuousSupport`,
					'unproved-seam-continuity',
					'Seam support must be proved continuous.',
				),
			);
		if (typeof proof.chartKeyA !== 'string' || typeof proof.chartKeyB !== 'string')
			issues.push(issue(base, 'invalid-chart-key', 'Seam chart keys must be strings.'));
	});
	return { ok: issues.length === 0, issues };
}

export function buildV1ReceiverGeometry(
	options: V1ReceiverGeometryOptions,
): V1ReceiverGeometryResult {
	const { scene } = options;
	if (!scene || typeof scene.occurrences !== 'object')
		return {
			ok: false,
			reason: 'invalid-scene',
			message: 'V1 receiver geometry requires an OpticalScene.',
		};
	const patchSize = options.patchSizeM ?? 0.5;
	if (!(patchSize > 0) || !Number.isFinite(patchSize))
		return {
			ok: false,
			reason: 'invalid-patch-size',
			message: 'Patch size must be positive and finite.',
		};
	const maxDepth = options.maxQuadratureDepth ?? 6;
	if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 16)
		return {
			ok: false,
			reason: 'invalid-quadrature-depth',
			message: 'Quadrature depth must be an integer in 0..16.',
		};
	const selectedPaths = options.occurrencePaths ? new Set(options.occurrencePaths) : null;
	const entries = [...scene.occurrences.entries()]
		.filter(([path]) => selectedPaths === null || selectedPaths.has(path))
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	if (entries.length === 0)
		return {
			ok: false,
			reason: 'empty-scene',
			message: 'No selected V1 occurrences are available for receiver geometry.',
		};
	const patchesByPath = new Map<string, ReturnType<typeof occurrencePatches>>();
	const solids: Solid[] = [];
	for (const [path, occurrence] of entries) {
		const patches = occurrencePatches(occurrence, patchSize);
		patchesByPath.set(path, patches);
		if (patches.solid) solids.push(solidOf(path, patches.solid));
	}
	const cells: ReceiverLeafSpec[] = [];
	const summaries: V1OccurrenceGeometrySummary[] = [];
	let leafSerial = 0;
	for (const [path, occurrence] of entries) {
		const patches = patchesByPath.get(path)!;
		const parity: 1 | -1 = occurrence.parity;
		const determinantSign: 1 | -1 = occurrence.world.determinant() < 0 ? -1 : 1;
		const sides = new Set<'front' | 'back'>();
		const barrierGroups = new Set<string>();
		let patchCount = 0;
		let contactCutCount = 0;
		let alphaMaskedCellCount = 0;
		let coveredAreaM2 = 0;
		for (const patch of patches.patches) {
			const materialIndex = occurrence.mesh.ranges[patch.range]?.range.materialIndex;
			const material = materialIndex !== undefined ? occurrence.materials[materialIndex] : null;
			if (!material || material.surface.kind !== 'opaque') continue;
			const touching = touchingSolids(patch, solids);
			const split = touching.length > 0 ? contactSplit(patch, touching) : null;
			const pieces = split ? split.patches : [patch];
			if (split) contactCutCount += 1;
			for (const piece of pieces) {
				patchCount += 1;
				const sideName = piece.side === 0 ? 'front' : 'back';
				sides.add(sideName);
				const frame = chartFrame(piece, parity);
				const projected = projectedTriangles(piece, frame);
				if (projected.polygons.length === 0 || !(projected.area > 1e-12)) continue;
				const bounds = projected.bounds;
				const boundsArea = (bounds.uMax - bounds.uMin) * (bounds.vMax - bounds.vMin);
				if (!(boundsArea > 0)) continue;
				const chartId = `v1-chart:${path}:${sideName}:${patch.range}:${patch.key}:p${parity}`;
				const component = `v1-comp:${path}:${sideName}:p${parity}`;
				const barrierGroup = encodeCanonicalTuple([
					'g4-v1-barrier/v1',
					path,
					sideName,
					component,
					String(parity),
				]);
				barrierGroups.add(barrierGroup);
				const leafId = `v1-cell-${leafSerial++}`;
				const polygon: Polygon2 = [
					[bounds.uMin, bounds.vMin],
					[bounds.uMax, bounds.vMin],
					[bounds.uMax, bounds.vMax],
					[bounds.uMin, bounds.vMax],
				];
				const alphaMasked = material.coverage !== null;
				let coveredArea = projected.area;
				let supportError = 0;
				let spec: ReceiverLeafSpec;
				if (alphaMasked) {
					const classify = (rect: ReceiverBounds) =>
						classifyAlphaRect(
							rect,
							frame,
							projected.polygons,
							occurrence,
							material,
							materialIndex!,
						);
					const measured = measureQuadrature(bounds, classify, maxDepth);
					if (!(measured.coveredAreaM2 > 1e-12)) continue;
					coveredArea = measured.coveredAreaM2;
					supportError = measured.errorM2;
					alphaMaskedCellCount += 1;
					spec = {
						leaf: {
							leafId,
							domainKey: `v1-domain:${path}`,
							occurrencePath: path,
							meshRevision: occurrence.record.mesh,
							side: sideName,
							component,
							chart: { kind: 's1-chart', chartId },
							bounds,
							geometricAreaM2: boundsArea,
							coveredAreaM2: coveredArea,
							supportErrorM2: supportError,
							coverageStatus: 'supported',
						},
						chartAreaScaleM2: 1,
						polygon,
						boundedQuadrature: { classify, maxDepth },
						barrierGroup,
					};
				} else {
					spec = {
						leaf: {
							leafId,
							domainKey: `v1-domain:${path}`,
							occurrencePath: path,
							meshRevision: occurrence.record.mesh,
							side: sideName,
							component,
							chart: { kind: 's1-chart', chartId },
							bounds,
							geometricAreaM2: boundsArea,
							coveredAreaM2: coveredArea,
							supportErrorM2: 0,
							coverageStatus: 'supported',
						},
						chartAreaScaleM2: 1,
						polygon,
						coveragePolygons: projected.polygons,
						barrierGroup,
					};
				}
				cells.push(spec);
				coveredAreaM2 += coveredArea;
			}
		}
		summaries.push(
			freezeContract({
				path,
				parity,
				determinantSign,
				sides: [...sides].sort(),
				patchCount,
				contactCutCount,
				alphaMaskedCellCount,
				coveredAreaM2,
				barrierGroups: [...barrierGroups].sort(),
			}),
		);
	}
	if (cells.length === 0)
		return {
			ok: false,
			reason: 'no-receiver-cells',
			message: 'V1 geometry produced no supported receiver cells.',
		};
	const built = createReceiverMesh({
		partitionGeneration: options.partitionGeneration,
		coverageRevision: options.coverageRevision,
		contactRevision: options.contactRevision,
		cells,
		provedSeams: [],
	});
	if (!built.ok)
		return {
			ok: false,
			reason: built.reason,
			message: built.message,
		};
	return freezeContract({
		ok: true as const,
		mesh: built.mesh,
		occurrences: summaries,
		solids: solids.map((solid) => solid.path).sort(),
		seamPolicy: V1_SEAM_POLICY,
	});
}

/** Convenience: total covered area of a receiver mesh. */
export function receiverMeshCoveredArea(mesh: ReceiverMesh): number {
	let total = 0;
	for (const cell of mesh.cells) if (cell.isLeaf) total += cell.coveredAreaM2;
	return total;
}

/** Convenience: polygon area helper for tests. */
export function receiverCellPolygonArea(cell: { readonly polygon: Polygon2 }): number {
	return polygonArea(cell.polygon);
}
