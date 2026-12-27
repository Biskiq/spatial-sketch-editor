/**
 * G4 · Conditional planar cohort integrator on the resident 1 m page family.
 *
 * Integrates every frozen eligible `(source -> smooth-delta sheet -> convex planar solid)`
 * word in `PlanarWordDispatchTable` across the 8 independent replicates, clipping
 * each refracted beam (opposite face, side exits, and resting-contact `under-dielectric`)
 * against the actual covered V1 receiver triangles and accumulating extensive spectral
 * flux into `ResidentSourceAccumulator` (exact 64-bit signed integers with telescoping
 * cumulative rounding) plus optional U-receiver deposits.
 *
 * Uses counter-based deterministic streams keyed by `(seed, sourceId, wordId, replicate, draw)`
 * independent of worker scheduling, page order, or unrelated edits.
 */
import { bulgeOf } from './curved-charts';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { coneSolidAngle, sampleEmitter, tangentFrame } from '../emitters/sampling';
import { drainSteps } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import { dot, neg } from '../transport/context';
import { evaluateForwardSkyField } from './forward-emission';
import { mediumSigmaAt } from './forward-scattering';
import type { AdmittedForwardSource } from './forward-source-admission';
import { hashWords128 } from './measure-stage';
import {
	buildGroupBeamPlane,
	buildRefractedPlanarBeams,
	buildSceneBlockerIndex,
	coupledSpectralNodes,
	evaluateBeamOnReceiverTriangle,
	nodeWavelength,
	preCullDrawBlockers,
	glassPassage,
	preCullGroupSeg3Blockers,
	solidContacts,
	smoothSheetTransfer,
	spectralNodeDual,
	type PlanarWordDispatchTable,
	type PlanarWordEntry,
	type ReceiverTriEdge,
} from './planar-words';
import type { KeptDeposit } from './production-u-store';
import {
	leafPatchKeyOf,
	receiverCellCoveredTriangles,
	type ReceiverMesh,
} from './receiver-coverage';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { chooseFrozenQuantum, ResidentSourceAccumulator } from './resident-pages';
import type { Ws6IntegratedCasters, Ws6ReplicateLeafSums } from './ws6-terminal-checks';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';
import { dispersive, SPECTRAL_BUNDLE_LANES, WAVELENGTH_NODES } from './wavelength-lanes';

type Tri3 = readonly [Vec3, Vec3, Vec3];
type IndexedTri = {
	readonly verts: Tri3;
	readonly edges: readonly [ReceiverTriEdge, ReceiverTriEdge, ReceiverTriEdge];
};

/** Pre-indexed receiver leaf geometry for fast conservative beam culling. */
type IndexedLeaf = {
	readonly leafIndex: number;
	readonly leafId: string;
	readonly occurrencePath: string;
	readonly normal: Vec3;
	readonly d: number;
	/** How far the surface leaves that plane. */
	readonly bulge: number;
	readonly minX: number;
	readonly minY: number;
	readonly minZ: number;
	readonly maxX: number;
	readonly maxY: number;
	readonly maxZ: number;
	readonly triangles: readonly IndexedTri[];
};

/** Leaves grouped by coplanar receiver chart with a 1 m spatial page grid for O(touched) lookup. */
type IndexedChartGroup = {
	readonly occurrencePath: string;
	readonly underDielectric: boolean;
	readonly normal: Vec3;
	readonly d: number;
	/** How far the surface leaves that plane. */
	readonly bulge: number;
	readonly minX: number;
	readonly minY: number;
	readonly minZ: number;
	readonly maxX: number;
	readonly maxY: number;
	readonly maxZ: number;
	readonly leaves: readonly IndexedLeaf[];
	/** 1 m world-voxel page grid (`x,y,z -> leaves`) for O(touched pages) beam culling. */
	readonly pages: ReadonlyMap<string, readonly IndexedLeaf[]>;
};

export type PlanarReceiverIndex = {
	readonly leafIds: readonly string[];
	readonly groups: readonly IndexedChartGroup[];
	/** Leaves with a surface whose place no chart tells: they get none of this light. */
	readonly unbound: number;
};

/** Build a compact spatial index of covered receiver leaf triangles grouped by chart plane. */
export function buildPlanarReceiverIndex(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
	leafPatchKeys: Readonly<Record<string, string>>,
): PlanarReceiverIndex {
	return drainSteps(buildPlanarReceiverIndexSteps(mesh, bindings, leafPatchKeys));
}

/** Cooperative version of `buildPlanarReceiverIndex` yielding every 1024 leaves. */
export function* buildPlanarReceiverIndexSteps(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
	leafPatchKeys: Readonly<Record<string, string>>,
): Generator<void, PlanarReceiverIndex, void> {
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	yield;
	const leafIds = leaves.map((c) => c.cellId);
	const bindingByPatch = new Map(bindings.map((b) => [b.patchKey, b]));

	const groupMap = new Map<
		string,
		{
			occurrencePath: string;
			underDielectric: boolean;
			normal: Vec3;
			d: number;
			bulge: number;
			minX: number;
			minY: number;
			minZ: number;
			maxX: number;
			maxY: number;
			maxZ: number;
			leaves: IndexedLeaf[];
			pages: Map<string, IndexedLeaf[]>;
		}
	>();

	let unbound = 0;
	for (let i = 0; i < leaves.length; i++) {
		if (i % 1024 === 1023) yield;
		const cell = leaves[i]!;
		const binding = bindingByPatch.get(leafPatchKeyOf(leafPatchKeys, cell) ?? '');
		if (!binding) {
			// Its place is not known, so none of this light can be put there.
			if (receiverCellCoveredTriangles(mesh, cell).length > 0) unbound += 1;
			continue;
		}
		const { origin, uAxis, vAxis, normal } = binding.frame;
		const covTris = receiverCellCoveredTriangles(mesh, cell);
		if (covTris.length === 0) continue;

		let minX = Infinity,
			minY = Infinity,
			minZ = Infinity;
		let maxX = -Infinity,
			maxY = -Infinity,
			maxZ = -Infinity;
		const triangles: IndexedTri[] = [];
		for (const tri of covTris) {
			const pts = tri.corners.map(([u, v]): Vec3 => {
				const x = origin[0] + u * uAxis[0] + v * vAxis[0];
				const y = origin[1] + u * uAxis[1] + v * vAxis[1];
				const z = origin[2] + u * uAxis[2] + v * vAxis[2];
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (z < minZ) minZ = z;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
				if (z > maxZ) maxZ = z;
				return [x, y, z];
			});
			const a = pts[0]!,
				b = pts[1]!,
				c = pts[2]!;
			const abx = b[0] - a[0],
				aby = b[1] - a[1],
				abz = b[2] - a[2];
			const acx = c[0] - a[0],
				acy = c[1] - a[1],
				acz = c[2] - a[2];
			const cx = aby * acz - abz * acy;
			const cy = abz * acx - abx * acz;
			const cz = abx * acy - aby * acx;
			const flip = cx * normal[0] + cy * normal[1] + cz * normal[2] < 0;
			const ord: Tri3 = flip ? [a, c, b] : [a, b, c];
			const makeEdge = (va: Vec3, vb: Vec3): ReceiverTriEdge => {
				const ex = vb[0] - va[0],
					ey = vb[1] - va[1],
					ez = vb[2] - va[2];
				const ix = normal[1] * ez - normal[2] * ey;
				const iy = normal[2] * ex - normal[0] * ez;
				const iz = normal[0] * ey - normal[1] * ex;
				const il = Math.hypot(ix, iy, iz);
				const nx = il > 1e-12 ? ix / il : 0;
				const ny = il > 1e-12 ? iy / il : 0;
				const nz = il > 1e-12 ? iz / il : 0;
				return { nx, ny, nz, hd: -(nx * va[0] + ny * va[1] + nz * va[2]) };
			};
			triangles.push({
				verts: [a, b, c],
				edges: [makeEdge(ord[0], ord[1]), makeEdge(ord[1], ord[2]), makeEdge(ord[2], ord[0])],
			});
		}
		const underDielectric = Boolean(binding.underDielectric);
		const d = dot(normal, origin);
		const gKey = `${binding.path}\0${binding.chartKey}\0${underDielectric ? 1 : 0}`;
		let group = groupMap.get(gKey);
		if (!group) {
			group = {
				occurrencePath: binding.path,
				underDielectric,
				normal,
				d,
				bulge: 0,
				minX: Infinity,
				minY: Infinity,
				minZ: Infinity,
				maxX: -Infinity,
				maxY: -Infinity,
				maxZ: -Infinity,
				leaves: [],
				pages: new Map(),
			};
			groupMap.set(gKey, group);
		}
		const bulge = bulgeOf(binding.frame, binding.triangles);
		group.bulge = Math.max(group.bulge, bulge);
		group.minX = Math.min(group.minX, minX);
		group.minY = Math.min(group.minY, minY);
		group.minZ = Math.min(group.minZ, minZ);
		group.maxX = Math.max(group.maxX, maxX);
		group.maxY = Math.max(group.maxY, maxY);
		group.maxZ = Math.max(group.maxZ, maxZ);
		const indexedLeaf: IndexedLeaf = {
			leafIndex: i,
			leafId: cell.cellId,
			occurrencePath: binding.path,
			normal,
			d,
			bulge,
			minX,
			minY,
			minZ,
			maxX,
			maxY,
			maxZ,
			triangles,
		};
		group.leaves.push(indexedLeaf);
		const px0 = Math.floor(minX);
		const px1 = Math.floor(maxX);
		const py0 = Math.floor(minY);
		const py1 = Math.floor(maxY);
		const pz0 = Math.floor(minZ);
		const pz1 = Math.floor(maxZ);
		for (let px = px0; px <= px1; px++) {
			for (let py = py0; py <= py1; py++) {
				for (let pz = pz0; pz <= pz1; pz++) {
					const pk = `${px},${py},${pz}`;
					let bucket = group.pages.get(pk);
					if (!bucket) {
						bucket = [];
						group.pages.set(pk, bucket);
					}
					bucket.push(indexedLeaf);
				}
			}
		}
	}
	return { leafIds, groups: [...groupMap.values()], unbound };
}

/** Deterministic `sfc32` PRNG keyed by 4 u32 words. */
function makeRng(a: number, b: number, c: number, d: number): () => number {
	let x = a | 0;
	let y = b | 0;
	let z = c | 0;
	let w = d | 0;
	const next = (): number => {
		const t = (((x + y) | 0) + w) | 0;
		w = (w + 1) | 0;
		x = y ^ (y >>> 9);
		y = (z + (z << 3)) | 0;
		z = (z << 21) | (z >>> 11);
		z = (z + t) | 0;
		return (t >>> 0) / 4294967296;
	};
	for (let i = 0; i < 12; i++) next();
	return next;
}

/**
 * Compute a conservative bounding spherical cap `(axis, cosMax)` of all directions `ω`
 * (pointing from `solid` toward `sheet`) that can connect any corner of `solid` to any
 * corner of `sheet`. Guaranteed 100% support for sky words crossing `sheet -> solid`.
 */
function conservativeSheetSolidCone(word: PlanarWordEntry): {
	readonly axis: Vec3;
	readonly cosMax: number;
	readonly solidAngle: number;
} {
	const { sheet, solid } = word;
	if (!sheet) return { axis: [0, 1, 0], cosMax: -1, solidAngle: 4 * Math.PI };
	const sCorners: Vec3[] = [
		[
			sheet.centre[0] - sheet.u[0] - sheet.v[0],
			sheet.centre[1] - sheet.u[1] - sheet.v[1],
			sheet.centre[2] - sheet.u[2] - sheet.v[2],
		],
		[
			sheet.centre[0] + sheet.u[0] + sheet.v[0],
			sheet.centre[1] + sheet.u[1] + sheet.v[1],
			sheet.centre[2] + sheet.u[2] + sheet.v[2],
		],
		[
			sheet.centre[0] + sheet.u[0] - sheet.v[0],
			sheet.centre[1] + sheet.u[1] - sheet.v[1],
			sheet.centre[2] + sheet.u[2] - sheet.v[2],
		],
		[
			sheet.centre[0] - sheet.u[0] + sheet.v[0],
			sheet.centre[1] - sheet.u[1] + sheet.v[1],
			sheet.centre[2] - sheet.u[2] + sheet.v[2],
		],
	];
	const bMin = solid.boundsMin;
	const bMax = solid.boundsMax;
	const bCorners: Vec3[] = [];
	for (let ix = 0; ix < 2; ix++)
		for (let iy = 0; iy < 2; iy++)
			for (let iz = 0; iz < 2; iz++)
				bCorners.push([ix ? bMax[0] : bMin[0], iy ? bMax[1] : bMin[1], iz ? bMax[2] : bMin[2]]);

	// Axis from solid center to sheet center
	const dx = sheet.centre[0] - solid.center[0];
	const dy = sheet.centre[1] - solid.center[1];
	const dz = sheet.centre[2] - solid.center[2];
	const len = Math.hypot(dx, dy, dz);
	const axis: Vec3 = len > 1e-9 ? [dx / len, dy / len, dz / len] : [1, 0, 0];

	let minCos = 1;
	for (const sc of sCorners) {
		for (const bc of bCorners) {
			const vx = sc[0] - bc[0];
			const vy = sc[1] - bc[1];
			const vz = sc[2] - bc[2];
			const vl = Math.hypot(vx, vy, vz);
			if (vl <= 1e-9) continue;
			const c = (vx * axis[0] + vy * axis[1] + vz * axis[2]) / vl;
			if (c < minCos) minCos = c;
		}
	}
	// Pad slightly so boundary rays are strictly interior.
	const cosMax = Math.max(-1, minCos - 0.02);
	const solidAngle = 2 * Math.PI * (1 - cosMax);
	return { axis, cosMax, solidAngle };
}

/** Sample a direction uniformly inside the spherical cap `(axis, cosMax)`. */
function sampleSphericalCap(axis: Vec3, cosMax: number, u1: number, u2: number): Vec3 {
	const z = 1 - u1 * (1 - cosMax);
	const r = Math.sqrt(Math.max(0, 1 - z * z));
	const phi = 2 * Math.PI * u2;
	const [tx, bx] = tangentFrame(axis);
	const cx = r * Math.cos(phi);
	const cy = r * Math.sin(phi);
	return [
		cx * tx[0] + cy * bx[0] + z * axis[0],
		cx * tx[1] + cy * bx[1] + z * axis[1],
		cx * tx[2] + cy * bx[2] + z * axis[2],
	];
}

export type PlanarSourceResult = {
	readonly sourceId: string;
	readonly accumulator: ResidentSourceAccumulator;
	/** Per-replicate extensive flux `[rep][leaf][3]` divided by `drawsPerReplicate`. */
	readonly replicateExtensive: Float64Array;
	/** Mean extensive flux per leaf `[leaf][3]` averaged across all replicates. */
	readonly meanExtensive: Float64Array;
	/** Exact `Ws6ReplicateLeafSums` for `ws6TerminalVarianceSteps`. */
	readonly replicateSums: Ws6ReplicateLeafSums;
	/** Total scene flux `[R, G, B]` averaged across replicates. */
	readonly flux: readonly [number, number, number];
	/** Exact 3×3 sample covariance of `flux` across the independent replicates. */
	readonly covariance: number[][] | null;
	readonly drawsPerReplicate: number;
	readonly totalDraws: number;
	readonly beamsEvaluated: number;
	readonly cellOverlaps: number;
	readonly fallbackOverlaps: number;
	readonly elapsedMs: number;
	/** Light of each caster, as a photon would tell: a pane is met first, the solid behind it aimed at. */
	readonly casters: Ws6IntegratedCasters;
};

/**
 * Build independently stratified 2D direction + 1D hero-wavelength draw coordinates
 * on `[0, 1)^3` for any positive integer `drawsPerRep` (square or non-square).
 *
 * - For composite `N = nx * ny` with `nx >= 2, ny >= 2`, direction `(uDir1, uDir2)`
 *   uses a balanced `nx × ny` 2D stratified grid visiting every cell exactly once.
 * - For prime `N` (or `N === 1`), direction `(uDir1, uDir2)` uses a 2D Latin Hypercube
 *   (two independent Fisher-Yates permutations) so both marginals are exact `1/N` strata.
 * - Hero wavelength `heroU` always uses an independent Fisher-Yates permutation of `0..N-1`
 *   so marginal wavelength stratification is exact AND conditional on any direction cell,
 *   every wavelength stratum has exact uniform `1/N` probability (full joint support).
 */
export function buildPlanarDrawStrata(
	drawsPerRep: number,
	rng: () => number,
): {
	readonly uDir1: Float64Array;
	readonly uDir2: Float64Array;
	readonly heroU: Float64Array;
} {
	const n = Math.max(1, Math.trunc(drawsPerRep));
	const uDir1 = new Float64Array(n);
	const uDir2 = new Float64Array(n);
	const heroU = new Float64Array(n);

	const permute = (): Uint32Array => {
		const p = new Uint32Array(n);
		for (let i = 0; i < n; i++) p[i] = i;
		for (let i = n - 1; i > 0; i--) {
			const j = Math.floor(rng() * (i + 1));
			const tmp = p[i]!;
			p[i] = p[j]!;
			p[j] = tmp;
		}
		return p;
	};

	let nx = Math.floor(Math.sqrt(n));
	while (nx > 1 && n % nx !== 0) nx--;
	if (nx >= 2) {
		const ny = n / nx;
		for (let k = 0; k < n; k++) {
			const gx = k % nx;
			const gy = Math.floor(k / nx);
			uDir1[k] = (gx + rng()) / nx;
			uDir2[k] = (gy + rng()) / ny;
		}
	} else {
		const permX = permute();
		const permY = permute();
		for (let k = 0; k < n; k++) {
			uDir1[k] = (permX[k]! + rng()) / n;
			uDir2[k] = (permY[k]! + rng()) / n;
		}
	}

	const permHero = permute();
	for (let k = 0; k < n; k++) {
		heroU[k] = (permHero[k]! + rng()) / n;
	}

	return { uDir1, uDir2, heroU };
}

/** What the arrays of one source's result take: its sums as words and as numbers, and both means. */
export const planarFieldBytes = (leafCount: number, replicates: number): number =>
	leafCount * 3 * 8 * (3 * replicates + 1);

export type PlanarIntegrationOptions = {
	readonly scene: OpticalScene;
	readonly index: PlanarReceiverIndex;
	readonly dispatch: PlanarWordDispatchTable;
	readonly sources: readonly AdmittedForwardSource[];
	readonly replicates: number;
	readonly seed: number;
	/** Optional per-source radiometric unit scale (`spectrumScale * powerConversion`, default 1). */
	readonly unitScaleBySource?: ReadonlyMap<string, number>;
	/** Optional draw counts override (for prefix / settled / sensitivity experiments). */
	readonly draws?: {
		readonly distantSmooth?: number;
		readonly distantRough?: number;
		readonly sky?: number;
	};
	/** Optional U-receiver deposit sink (receives exact weighted spectral bundle per hit leaf). */
	readonly onUDeposit?: (deposit: KeptDeposit, replicate: number, drawCount: number) => void;
};

/**
 * Integrate all frozen eligible planar words in `dispatch`, returning exact
 * 8-replicate `ResidentSourceAccumulator` fields per source.
 */
export function* integratePlanarWordsSteps(
	options: PlanarIntegrationOptions,
): Generator<void, Map<string, PlanarSourceResult>, void> {
	const { scene, index, dispatch, sources, replicates, seed, onUDeposit } = options;
	const results = new Map<string, PlanarSourceResult>();
	if (dispatch.entries.length === 0) return results;

	const leafCount = index.leafIds.length;
	const lamps = sources.flatMap((source) => (source.kind === 'rect' ? [source.emitter] : []));
	const blockers = buildSceneBlockerIndex(scene, lamps);
	const distantSmoothDraws = options.draws?.distantSmooth ?? 8;
	const distantRoughDraws = options.draws?.distantRough ?? 32;
	const skyDraws = options.draws?.sky ?? 8;
	const visitedLeafMark = new Uint32Array(leafCount);
	let visitStamp = 0;

	for (const source of sources) {
		const words = dispatch.bySource.get(source.sourceId);
		if (!words || words.length === 0) continue;
		const t0 = performance.now();

		// Determine per-replicate draw count from source kind & solid regime.
		const hasRough = words.some((w) => w.solid.regime === 'rough-ggx');
		const drawsPerRep =
			source.kind === 'sky' ? skyDraws : hasRough ? distantRoughDraws : distantSmoothDraws;

		// Choose frozen power-of-two quantum from conservative physical flux bound:
		// max source radiance/irradiance × max solid face area × spectral dual norm (4) × words × draws × headroom.
		const unitScale = options.unitScaleBySource?.get(source.sourceId) ?? 1;
		let maxFaceArea = 1;
		for (const w of words) {
			for (const f of w.solid.faces) {
				if (f.area > maxFaceArea) maxFaceArea = f.area;
			}
		}
		let sourceRadiometricBound = 1;
		if (source.kind === 'distant') {
			const angle = source.cone.angularRadius;
			const gain =
				angle > 0 && source.calibration === 'exact-normal-irradiance'
					? coneSolidAngle(angle) / (Math.PI * Math.sin(angle) ** 2)
					: 1;
			sourceRadiometricBound =
				Math.max(
					1,
					Math.abs(source.irradiance[0]!),
					Math.abs(source.irradiance[1]!),
					Math.abs(source.irradiance[2]!),
				) * gain;
		} else if (source.kind === 'sky') {
			const f = source.field;
			let maxRad = 1;
			if (f.kind === 'uniform') {
				maxRad = Math.max(
					1,
					Math.abs(f.radiance[0]!),
					Math.abs(f.radiance[1]!),
					Math.abs(f.radiance[2]!),
				);
			} else {
				for (let i = 0; i < f.rgb.length; i++) {
					const v = Math.abs(f.rgb[i]!);
					if (v > maxRad) maxRad = v;
				}
			}
			sourceRadiometricBound = maxRad * 4 * Math.PI;
		}
		const conservativeBound =
			sourceRadiometricBound *
			Math.max(1, Math.abs(unitScale)) *
			maxFaceArea *
			words.length *
			drawsPerRep *
			64;
		const quantum = chooseFrozenQuantum(conservativeBound);
		const accumulator = new ResidentSourceAccumulator(leafCount, replicates, 3, [
			quantum,
			quantum,
			quantum,
		]);
		accumulator.rootCounts.fill(drawsPerRep);

		let beamsEvaluated = 0;
		let cellOverlaps = 0;
		let fallbackOverlaps = 0;
		const casters = { met: new Map<string, number[]>(), aimed: new Map<string, number[]>() };
		const credit = (to: Map<string, number[]>, path: string, rep: number, light: number) => {
			let sums = to.get(path);
			if (!sums) to.set(path, (sums = new Array<number>(replicates).fill(0)));
			sums[rep]! += light / drawsPerRep;
		};

		const [s0, s1] = hashWords128(`planar-words/v1:${seed}:${source.sourceId}`);

		for (const word of words) {
			const contacts = solidContacts(blockers, word);
			const skyCone = source.kind === 'sky' ? conservativeSheetSolidCone(word) : null;

			for (let r = 0; r < replicates; r++) {
				// Independent 2D direction + 1D hero-wavelength stratification per (word, replicate)
				const strataRng = makeRng(
					s0 ^ (word.wordId * 0x9e3779b9),
					s1 ^ (r * 0x85ebca6b),
					0x7f4a7c15,
					seed,
				);
				const strata = buildPlanarDrawStrata(drawsPerRep, strataRng);

				for (let k = 0; k < drawsPerRep; k++) {
					yield;
					const rng = makeRng(s0 ^ (word.wordId * 0x9e3779b9), s1 ^ (r * 0x85ebca6b), k, seed);
					const uDir1 = strata.uDir1[k]!;
					const uDir2 = strata.uDir2[k]!;

					let toward: Vec3;
					let sourceRgb: Rgb;
					if (source.kind === 'distant') {
						const sample = sampleEmitter(source.cone, word.solid.center, uDir1, uDir2);
						if (!sample) continue;
						toward = sample.direction;
						const angle = source.cone.angularRadius;
						const gain =
							angle > 0 && source.calibration === 'exact-normal-irradiance'
								? coneSolidAngle(angle) / (Math.PI * Math.sin(angle) ** 2)
								: 1;
						sourceRgb = [
							source.irradiance[0]! * gain,
							source.irradiance[1]! * gain,
							source.irradiance[2]! * gain,
						];
					} else if (source.kind === 'sky') {
						toward = sampleSphericalCap(skyCone!.axis, skyCone!.cosMax, uDir1, uDir2);
						const rad = evaluateForwardSkyField(source.field, toward).radiance;
						const sr = skyCone!.solidAngle;
						sourceRgb = [rad[0]! * sr, rad[1]! * sr, rad[2]! * sr];
					} else {
						continue;
					}
					if (!(sourceRgb[0] + sourceRgb[1] + sourceRgb[2] > 0)) continue;
					const d0 = neg(toward);

					const ggxDraws: readonly [number, number, number, number] | undefined =
						word.solid.regime === 'rough-ggx' ? [rng(), rng(), rng(), rng()] : undefined;

					// Coupled 8-wavelength bundle matching `SpectralLanes` (independently stratified hero offset)
					const heroU = strata.heroU[k]!;
					const firstNode = Math.min(
						WAVELENGTH_NODES - 1,
						Math.floor(heroU * (WAVELENGTH_NODES / SPECTRAL_BUNDLE_LANES)),
					);
					const nodes = coupledSpectralNodes(firstNode);
					const laneNorm = 400 / SPECTRAL_BUNDLE_LANES;
					const roundU = rng();

					// Accumulate per-leaf spectral weights for telescoping integer deposit, while
					// preserving distinct directional arrivals `(dir, normal, node/bundle)` for U-receivers!
					const leafChannelSums = new Map<number, [number, number, number]>();
					const leafDirectionalU = onUDeposit
						? new Map<
								number,
								{
									readonly dir: Vec3;
									readonly normal: Vec3;
									readonly firstNode: number;
									readonly laneCount: number;
									readonly weights: number[];
								}[]
							>()
						: null;

					const drawBlockers = preCullDrawBlockers(blockers, word, d0);
					const scaledRgb: Rgb = [
						sourceRgb[0]! * unitScale,
						sourceRgb[1]! * unitScale,
						sourceRgb[2]! * unitScale,
					];
					const grey = scaledRgb[0] === scaledRgb[1] && scaledRgb[1] === scaledRgb[2];
					const laneSrcPower = new Float64Array(SPECTRAL_BUNDLE_LANES);
					for (let j = 0; j < SPECTRAL_BUNDLE_LANES; j++) {
						const lam = nodeWavelength(nodes[j]!);
						laneSrcPower[j] = Math.max(0, grey ? scaledRgb[0] : upsampleRgb(scaledRgb, lam));
					}
					// Exact non-dispersive constant-absorption fast path: when IOR and σ_a are
					// wavelength-invariant across the 8 coupled nodes, every wavelength traces
					// identical refracted beams and clipped triangles — evaluate geometry ONCE
					// and scale each lane by its exact spectral source power and sheet transmittance!
					let achromaticGeom = !dispersive(word.solid.medium);
					const laneSheetRatio = new Float64Array(SPECTRAL_BUNDLE_LANES).fill(1);
					if (achromaticGeom) {
						const lam0 = nodeWavelength(nodes[0]!);
						const sig0 = mediumSigmaAt(word.solid.medium, lam0)[0];
						for (let j = 1; j < SPECTRAL_BUNDLE_LANES; j++) {
							if (
								Math.abs(mediumSigmaAt(word.solid.medium, nodeWavelength(nodes[j]!))[0] - sig0) >
								1e-12
							) {
								achromaticGeom = false;
								break;
							}
						}
						if (achromaticGeom && word.sheet) {
							const dnAbs = Math.abs(dot(d0, word.sheet.normal));
							const t0 = smoothSheetTransfer(dnAbs, word.sheetRoughness, word.sheetColour, lam0);
							if (t0.smooth && t0.transmitWeight[0] > 0) {
								const w0 = t0.transmitWeight[0];
								for (let j = 1; j < SPECTRAL_BUNDLE_LANES; j++) {
									const tj = smoothSheetTransfer(
										dnAbs,
										word.sheetRoughness,
										word.sheetColour,
										nodeWavelength(nodes[j]!),
									);
									laneSheetRatio[j] = tj.smooth ? tj.transmitWeight[0] / w0 : 0;
								}
							} else {
								achromaticGeom = false;
							}
						}
					}
					// Pre-sum combined RGB factor per unit `leafFlux` for the achromatic fast path.
					let achroRgb0 = 0;
					let achroRgb1 = 0;
					let achroRgb2 = 0;
					let achroAnyPower = false;
					if (achromaticGeom) {
						for (let j = 0; j < SPECTRAL_BUNDLE_LANES; j++) {
							const p = laneSrcPower[j]! * laneSheetRatio[j]! * laneNorm;
							if (!(p > 0)) continue;
							achroAnyPower = true;
							const d = spectralNodeDual(nodes[j]!);
							achroRgb0 += p * d[0]!;
							achroRgb1 += p * d[1]!;
							achroRgb2 += p * d[2]!;
						}
					}
					const geomLanes = achromaticGeom ? 1 : SPECTRAL_BUNDLE_LANES;
					for (let j = 0; j < geomLanes; j++) {
						if (j > 0) yield;
						const nodeIdx = nodes[j]!;
						const lambdaNm = nodeWavelength(nodeIdx);
						const dual = spectralNodeDual(nodeIdx);
						const srcPower = laneSrcPower[j]!;
						if (achromaticGeom ? !achroAnyPower : !(srcPower > 0)) continue;

						const beams = buildRefractedPlanarBeams(word, d0, lambdaNm, ggxDraws);
						beamsEvaluated += beams.length;

						for (const beam of beams) {
							const glass = glassPassage(beam, contacts);
							if (glass === 'blocked') continue;
							// Project beam exit polygon onto each candidate chart plane and cull by AABB!
							let s3MinX = Infinity,
								s3MinY = Infinity,
								s3MinZ = Infinity;
							let s3MaxX = -Infinity,
								s3MaxY = -Infinity,
								s3MaxZ = -Infinity;
							for (const [u, v] of beam.launchPoly) {
								const ox = beam.pOut0[0] + u * beam.pOutU[0] + v * beam.pOutV[0];
								const oy = beam.pOut0[1] + u * beam.pOutU[1] + v * beam.pOutV[1];
								const oz = beam.pOut0[2] + u * beam.pOutU[2] + v * beam.pOutV[2];
								if (ox < s3MinX) s3MinX = ox;
								if (oy < s3MinY) s3MinY = oy;
								if (oz < s3MinZ) s3MinZ = oz;
								if (ox > s3MaxX) s3MaxX = ox;
								if (oy > s3MaxY) s3MaxY = oy;
								if (oz > s3MaxZ) s3MaxZ = oz;
							}
							for (const group of index.groups) {
								if ((beam.exitFaceId === -1) !== group.underDielectric) continue;
								const dnRecv = dot(beam.dExit, group.normal);
								if (!(dnRecv < -1e-7)) continue;

								const groupPlane = buildGroupBeamPlane(word, beam, group.normal, group.d);
								if (!groupPlane) continue;
								// Compute tight 3D AABB of `groupPlane.frontPoly` projected onto `group`'s plane.
								let pMinX = Infinity,
									pMinY = Infinity,
									pMinZ = Infinity;
								let pMaxX = -Infinity,
									pMaxY = -Infinity,
									pMaxZ = -Infinity;
								let minT3 = Infinity;
								let maxT3 = 0;
								for (let pi = 0; pi < groupPlane.frontPoly.length; pi++) {
									const [u, v] = groupPlane.frontPoly[pi]!;
									const t = groupPlane.tr0 + u * groupPlane.tru + v * groupPlane.trv;
									if (t < minT3) minT3 = t;
									if (t > maxT3) maxT3 = t;
									const rx = groupPlane.pR0[0] + u * groupPlane.pRU[0] + v * groupPlane.pRV[0];
									const ry = groupPlane.pR0[1] + u * groupPlane.pRU[1] + v * groupPlane.pRV[1];
									const rz = groupPlane.pR0[2] + u * groupPlane.pRU[2] + v * groupPlane.pRV[2];
									if (rx < pMinX) pMinX = rx;
									if (ry < pMinY) pMinY = ry;
									if (rz < pMinZ) pMinZ = rz;
									if (rx > pMaxX) pMaxX = rx;
									if (ry > pMaxY) pMaxY = ry;
									if (rz > pMaxZ) pMaxZ = rz;
								}
								const EPS = 1e-3;
								if (
									pMaxX < group.minX - EPS ||
									pMinX > group.maxX + EPS ||
									pMaxY < group.minY - EPS ||
									pMinY > group.maxY + EPS ||
									pMaxZ < group.minZ - EPS ||
									pMinZ > group.maxZ + EPS
								) {
									continue;
								}
								const preCulled = preCullGroupSeg3Blockers(
									drawBlockers,
									word,
									beam,
									group,
									minT3,
									maxT3,
									s3MinX,
									s3MinY,
									s3MinZ,
									s3MaxX,
									s3MaxY,
									s3MaxZ,
									contacts,
									glass,
								);
								if (preCulled.fullyOccluded) continue;

								// Query only 1 m pages overlapping the projected beam AABB!
								const qx0 = Math.floor(pMinX - EPS);
								const qx1 = Math.floor(pMaxX + EPS);
								const qy0 = Math.floor(pMinY - EPS);
								const qy1 = Math.floor(pMaxY + EPS);
								const qz0 = Math.floor(pMinZ - EPS);
								const qz1 = Math.floor(pMaxZ + EPS);
								visitStamp = (visitStamp + 1) >>> 0;
								if (visitStamp === 0) {
									visitedLeafMark.fill(0);
									visitStamp = 1;
								}
								let leavesVisitedInSlice = 0;
								for (let px = qx0; px <= qx1; px++) {
									for (let py = qy0; py <= qy1; py++) {
										for (let pz = qz0; pz <= qz1; pz++) {
											const bucket = group.pages.get(`${px},${py},${pz}`);
											if (!bucket) continue;
											for (let bi = 0; bi < bucket.length; bi++) {
												if (++leavesVisitedInSlice >= 32) {
													leavesVisitedInSlice = 0;
													yield;
												}
												const leaf = bucket[bi]!;
												if (visitedLeafMark[leaf.leafIndex] === visitStamp) continue;
												visitedLeafMark[leaf.leafIndex] = visitStamp;
												if (
													pMaxX < leaf.minX - EPS ||
													pMinX > leaf.maxX + EPS ||
													pMaxY < leaf.minY - EPS ||
													pMinY > leaf.maxY + EPS ||
													pMaxZ < leaf.minZ - EPS ||
													pMinZ > leaf.maxZ + EPS
												) {
													continue;
												}
												let leafFlux = 0;
												for (let ti = 0; ti < leaf.triangles.length; ti++) {
													const tri = leaf.triangles[ti]!;
													const [a, b, c] = tri.verts;
													const res = evaluateBeamOnReceiverTriangle(
														scene,
														word,
														beam,
														a,
														b,
														c,
														leaf.normal,
														leaf.occurrencePath,
														rng,
														2,
														blockers,
														preCulled,
														groupPlane,
														tri.edges,
														leaf.bulge,
													);
													if (res.clippedArea > 0) {
														cellOverlaps++;
														if (res.usedFallback) fallbackOverlaps++;
														leafFlux += res.flux;
													}
												}
												if (!(leafFlux > 0)) continue;
												let acc = leafChannelSums.get(leaf.leafIndex);
												if (!acc) {
													acc = [0, 0, 0];
													leafChannelSums.set(leaf.leafIndex, acc);
												}
												if (achromaticGeom) {
													acc[0] += leafFlux * achroRgb0;
													acc[1] += leafFlux * achroRgb1;
													acc[2] += leafFlux * achroRgb2;
													if (leafDirectionalU) {
														const inDir = neg(beam.dExit);
														let list = leafDirectionalU.get(leaf.leafIndex);
														if (!list) {
															list = [];
															leafDirectionalU.set(leaf.leafIndex, list);
														}
														let merged = false;
														for (const entry of list) {
															if (
																entry.laneCount === SPECTRAL_BUNDLE_LANES &&
																entry.dir[0] * inDir[0] +
																	entry.dir[1] * inDir[1] +
																	entry.dir[2] * inDir[2] >
																	1 - 1e-12
															) {
																for (let l = 0; l < SPECTRAL_BUNDLE_LANES; l++) {
																	entry.weights[l]! +=
																		laneSrcPower[l]! * laneSheetRatio[l]! * leafFlux * laneNorm;
																}
																merged = true;
																break;
															}
														}
														if (!merged) {
															const weights = new Array<number>(SPECTRAL_BUNDLE_LANES);
															for (let l = 0; l < SPECTRAL_BUNDLE_LANES; l++) {
																weights[l] =
																	laneSrcPower[l]! * laneSheetRatio[l]! * leafFlux * laneNorm;
															}
															list.push({
																dir: inDir,
																normal: leaf.normal,
																firstNode,
																laneCount: SPECTRAL_BUNDLE_LANES,
																weights,
															});
														}
													}
													continue;
												}
												const extensiveWeight = srcPower * leafFlux * laneNorm;
												acc[0] += extensiveWeight * dual[0]!;
												acc[1] += extensiveWeight * dual[1]!;
												acc[2] += extensiveWeight * dual[2]!;

												if (leafDirectionalU && extensiveWeight > 0) {
													const inDir = neg(beam.dExit);
													let list = leafDirectionalU.get(leaf.leafIndex);
													if (!list) {
														list = [];
														leafDirectionalU.set(leaf.leafIndex, list);
													}
													// Merge into an existing 8-lane bundle ONLY if incoming direction is
													// identical (non-dispersive same beam); otherwise preserve a distinct
													// directional event so dispersive and multi-order arrivals never alias!
													let merged = false;
													for (const entry of list) {
														if (
															entry.laneCount === SPECTRAL_BUNDLE_LANES &&
															entry.dir[0] * inDir[0] +
																entry.dir[1] * inDir[1] +
																entry.dir[2] * inDir[2] >
																1 - 1e-12
														) {
															entry.weights[j]! += extensiveWeight;
															merged = true;
															break;
														}
													}
													if (!merged) {
														if (j === 0 && !dispersive(word.solid.medium)) {
															const weights = new Array<number>(SPECTRAL_BUNDLE_LANES).fill(0);
															weights[0] = extensiveWeight;
															list.push({
																dir: inDir,
																normal: leaf.normal,
																firstNode,
																laneCount: SPECTRAL_BUNDLE_LANES,
																weights,
															});
														} else {
															list.push({
																dir: inDir,
																normal: leaf.normal,
																firstNode: nodeIdx,
																laneCount: 1,
																weights: [extensiveWeight],
															});
														}
													}
												}
											}
										}
									}
								}
							}
						}
					}

					// Deposit all touched leaves of this draw with telescoping cumulative rounding
					// in canonical sorted leaf order!
					if (leafChannelSums.size > 0) {
						const orderedLeaves = [...leafChannelSums.keys()].sort((a, b) => a - b);
						let drawScore = 0;
						for (const li of orderedLeaves) {
							const c = leafChannelSums.get(li)!;
							drawScore += Math.abs(c[0]) + Math.abs(c[1]) + Math.abs(c[2]);
						}
						if (drawScore > 0) {
							const solid = word.solid.occurrencePath;
							credit(casters.met, word.sheet?.path ?? solid, r, drawScore);
							credit(casters.aimed, solid, r, drawScore);
						}
						for (let ch = 0; ch < 3; ch++) {
							const vals = orderedLeaves.map((li) => leafChannelSums.get(li)![ch]!);
							accumulator.addFootprintPartition(r, ch, orderedLeaves, vals, roundU, 1);
						}
						if (onUDeposit && leafDirectionalU) {
							for (const li of orderedLeaves) {
								const list = leafDirectionalU.get(li);
								if (!list) continue;
								for (const uw of list) {
									onUDeposit(
										{
											leafId: index.leafIds[li]!,
											sourceId: source.sourceId,
											payload: {
												kind: 'spectral-bundle',
												spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
												measureTag: SPECTRAL_MEASURE_TAG,
												firstNode: uw.firstNode,
												laneCount: uw.laneCount,
												weights: uw.weights,
											},
											incomingDirection: uw.dir,
											address: { shadingNormal: uw.normal },
										},
										r,
										drawsPerRep,
									);
								}
							}
						}
					}
				}
			}
		}

		// Compute normalized per-replicate extensive flux `[rep][leaf][3]` (Watts per replicate),
		// mean extensive flux per leaf `[leaf][3]`, total flux, and 8-replicate covariance.
		const replicateSums = accumulator.toReplicateLeafSums();
		const replicateExtensive = new Float64Array(replicateSums.sums.length);
		const meanExtensive = new Float64Array(leafCount * 3);
		const invDraws = 1 / drawsPerRep;
		const invReps = 1 / replicates;
		const repTotals: [number, number, number][] = [];
		const stride = leafCount * 3;
		for (let r = 0; r < replicates; r++) {
			let tr = 0,
				tg = 0,
				tb = 0;
			const base = r * stride;
			for (let i = 0; i < stride; i += 3) {
				const vr = replicateSums.sums[base + i]! * invDraws;
				const vg = replicateSums.sums[base + i + 1]! * invDraws;
				const vb = replicateSums.sums[base + i + 2]! * invDraws;
				replicateExtensive[base + i] = vr;
				replicateExtensive[base + i + 1] = vg;
				replicateExtensive[base + i + 2] = vb;
				meanExtensive[i]! += vr * invReps;
				meanExtensive[i + 1]! += vg * invReps;
				meanExtensive[i + 2]! += vb * invReps;
				tr += vr;
				tg += vg;
				tb += vb;
			}
			repTotals.push([tr, tg, tb]);
		}
		const flux: [number, number, number] = [0, 0, 0];
		for (let r = 0; r < replicates; r++) {
			flux[0] += repTotals[r]![0]! * invReps;
			flux[1] += repTotals[r]![1]! * invReps;
			flux[2] += repTotals[r]![2]! * invReps;
		}
		const covariance =
			replicates < 2
				? null
				: [0, 1, 2].map((c) =>
						[0, 1, 2].map((d) => {
							let s = 0;
							for (let r = 0; r < replicates; r++) {
								s += (repTotals[r]![c]! - flux[c]!) * (repTotals[r]![d]! - flux[d]!);
							}
							return s / (replicates * (replicates - 1));
						}),
					);
		results.set(source.sourceId, {
			sourceId: source.sourceId,
			accumulator,
			replicateExtensive,
			meanExtensive,
			replicateSums,
			flux,
			covariance,
			drawsPerReplicate: drawsPerRep,
			totalDraws: drawsPerRep * replicates,
			beamsEvaluated,
			cellOverlaps,
			fallbackOverlaps,
			elapsedMs: performance.now() - t0,
			casters,
		});
	}
	return results;
}

/** Smooth RGB upsampling matching `transport/spectrum.ts`. */
import { upsample } from '../transport/spectrum';
function upsampleRgb(rgb: Rgb, lambdaNm: number): number {
	return upsample(rgb, lambdaNm);
}
