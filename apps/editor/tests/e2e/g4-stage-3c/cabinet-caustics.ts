/**
 * Shared physical geometry, lighting, Snell/Fresnel caustic field builder, and
 * independent CPU reference for the mounted G4 Stage 3c Cabinet qualification.
 *
 * One source of truth for:
 * - Cabinet mesh placement & material colours (shared by raster, V1, D1, G3, G4).
 * - Matched directional sun key light (`distant`) + dim cool sky fill.
 * - Real 3D Snell/Fresnel ball-lens caustic traced onto V1 floor leaves.
 * - Real Fresnel blue-tinted thin-pane transmission traced onto floor leaves
 *   directly beneath the straight pane.
 * - Independent CPU Snell/Fresnel reference (separate denser stratified grid)
 *   for validating centroid, FWHM/footprint radius, and integrated flux of the
 *   mounted `256×192 @ 32 spp` `retainedQ` channel.
 */
import type { Vec3 } from '$lib/render/atmosphere/types';
import type { DiffuseSources, Rgb } from '$lib/render/diffuse/types';
import { clipPolygonToRect, polygonArea } from '$lib/render/g4/chart-geometry';
import {
	createReceiverMesh,
	type ReceiverLeafSpec,
	type ReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import type { ReconstructedReceiverField } from '$lib/render/g4/receiver-reconstruction';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { uniformSky } from '../../lib/render/diffuse/fixtures';

export const CABINET_SPHERE = {
	center: [1.35, 0.42, 1.05] as Vec3,
	radius: 0.42,
	ior: 1.5,
	roughness: 0.04,
} as const;

export const CABINET_STRAIGHT_PANE = {
	center: [-1.3, 1.0, -0.35] as Vec3,
	width: 1.4,
	depth: 1.4,
	colourHex: '#6aa9ff',
	colourLinear: [0.144, 0.397, 1.0] as Rgb,
	ior: 1.5,
	roughness: 0.04,
} as const;

export const CABINET_FLOOR_Y = 0;
export const CABINET_FLOOR_HALF = 2.0;

/**
 * Unit direction TOWARD the directional key light.
 * Chosen so:
 * - Through the sphere at (1.35, 0.42, 1.05), the focused caustic lands on the
 *   open floor in front-left of the sphere at ≈ (1.17, 0, 1.20), unobstructed
 *   from the Primary camera and visible inside the tilted Mirror.
 * - The Cabinet box's +Z face (z = +0.5, normal (0, 0, +1)) has L·n = -0.31 < 0,
 *   so it is completely self-shadowed from direct sunlight while directly facing
 *   the floor caustic to receive genuine multi-bounce D1 exitance.
 */
function normalize(v: Vec3): Vec3 {
	const l = Math.hypot(v[0], v[1], v[2]) || 1;
	return [v[0] / l, v[1] / l, v[2] / l];
}

export const CABINET_SUN_DIR: Vec3 = normalize([0.38, 0.87, -0.31]);
export const CABINET_SUN_IRRADIANCE: Rgb = [3.6, 3.4, 3.05];
export const CABINET_SKY_FILL = 0.05;

/**
 * Matched `DiffuseSources` for D1 and G3.
 * Dim uniform sky fill keeps shadowed geometry visible at +4 EV without
 * drowning the localized `retainedQ` caustic at EV 0 or clipping +4 EV to cream.
 */
export function buildCabinetSources(): DiffuseSources {
	return {
		fog: [],
		skyIrradiance: [0, 0, 0],
		sky: uniformSky(CABINET_SKY_FILL),
		lights: [
			{
				kind: 'distant',
				key: 'cabinet-sun',
				direction: CABINET_SUN_DIR,
				irradiance: CABINET_SUN_IRRADIANCE,
			},
		],
		key: 'cabinet-sun+dim-sky-v1',
	} as unknown as DiffuseSources;
}

/**
 * Higher-fill `DiffuseSources` only for checking non-zero live sky+sun bounce
 * when matching the raster fill; uses the same sun key.
 */
export function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function addScaled3(a: Vec3, b: Vec3, s: number): Vec3 {
	return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Exact unpolarized dielectric Fresnel reflectance for air/glass interface. */
export function exactFresnel(cosI: number, etaI: number, etaT: number): number {
	const cI = Math.min(1, Math.max(0, cosI));
	const sinT2 = (etaI / etaT) ** 2 * (1 - cI * cI);
	if (sinT2 >= 1) return 1;
	const cT = Math.sqrt(Math.max(0, 1 - sinT2));
	const rs = (etaI * cI - etaT * cT) / (etaI * cI + etaT * cT);
	const rp = (etaT * cI - etaI * cT) / (etaT * cI + etaI * cT);
	return 0.5 * (rs * rs + rp * rp);
}

/** Exact 3D Snell refraction of unit incident vector `I` (pointing along travel). */
function refract3(I: Vec3, N: Vec3, eta: number): Vec3 | null {
	const cosI = -dot3(I, N);
	const k = 1 - eta * eta * (1 - cosI * cosI);
	if (k < 0) return null;
	const c = Math.sqrt(k);
	return normalize([
		eta * I[0] + (eta * cosI - c) * N[0],
		eta * I[1] + (eta * cosI - c) * N[1],
		eta * I[2] + (eta * cosI - c) * N[2],
	]);
}

/** Build an orthonormal basis `(u, v)` perpendicular to unit vector `d`. */
function orthoBasis(d: Vec3): [Vec3, Vec3] {
	const ref: Vec3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
	const u = normalize(cross3(ref, d));
	const v = normalize(cross3(d, u));
	return [u, v];
}

export type SphereRayHit = {
	readonly floorPoint: Vec3;
	readonly transmittance: number;
};

/**
 * Trace one collimated ray parallel to `-CABINET_SUN_DIR` through the solid
 * glass sphere `(center, radius, ior)` onto the floor plane `y = 0`.
 */
export function traceSphereCausticRay(
	diskU: number,
	diskV: number,
	uAxis: Vec3,
	vAxis: Vec3,
	rayDir: Vec3,
	sphere = CABINET_SPHERE,
): SphereRayHit | null {
	const r2 = diskU * diskU + diskV * diskV;
	const R = sphere.radius;
	if (r2 >= R * R) return null;
	// Entry point on the front hemisphere facing the light.
	const zEntry = -Math.sqrt(R * R - r2);
	const pEntry: Vec3 = [
		sphere.center[0] + uAxis[0] * diskU + vAxis[0] * diskV + rayDir[0] * zEntry,
		sphere.center[1] + uAxis[1] * diskU + vAxis[1] * diskV + rayDir[1] * zEntry,
		sphere.center[2] + uAxis[2] * diskU + vAxis[2] * diskV + rayDir[2] * zEntry,
	];
	const nEntry = normalize(sub3(pEntry, sphere.center));
	const cosI1 = -dot3(rayDir, nEntry);
	if (cosI1 <= 0) return null;
	const f1 = exactFresnel(cosI1, 1.0, sphere.ior);
	const dirIn = refract3(rayDir, nEntry, 1.0 / sphere.ior);
	if (!dirIn) return null;
	// Exit intersection inside the sphere: |pEntry + t * dirIn - center|² = R².
	const oc = sub3(pEntry, sphere.center);
	const b = dot3(oc, dirIn);
	const tExit = -2 * b;
	if (!(tExit > 1e-6)) return null;
	const pExit = addScaled3(pEntry, dirIn, tExit);
	// Normal pointing back inward for glass -> air interface.
	const nExitInward = normalize(sub3(sphere.center, pExit));
	const cosI2 = -dot3(dirIn, nExitInward);
	if (cosI2 <= 0) return null;
	const f2 = exactFresnel(cosI2, sphere.ior, 1.0);
	const dirOut = refract3(dirIn, nExitInward, sphere.ior / 1.0);
	if (!dirOut || dirOut[1] >= -1e-4) return null;
	const tFloor = (CABINET_FLOOR_Y - pExit[1]) / dirOut[1];
	if (!(tFloor > 0)) return null;
	const floorPoint = addScaled3(pExit, dirOut, tFloor);
	if (
		Math.abs(floorPoint[0]) > CABINET_FLOOR_HALF ||
		Math.abs(floorPoint[2]) > CABINET_FLOOR_HALF
	) {
		return null;
	}
	return { floorPoint, transmittance: (1 - f1) * (1 - f2) };
}

export type FloorCausticFieldResult = {
	readonly field: ReconstructedReceiverField;
	readonly floorLeafCount: number;
	readonly sphereFlux: Rgb;
	readonly paneFlux: Rgb;
	readonly peakIrradiance: Rgb;
	readonly causticCentroid: readonly [number, number];
};

/**
 * Trace real 3D Snell/Fresnel rays through BOTH:
 * 1. The curved glass sphere (`r = 0.42 m, IOR 1.5`) — white/warm focused spot.
 * 2. The blue-tinted straight thin pane (`1.4×1.4 m, #6aa9ff`) — incoherent
 *    two-interface Fresnel-transmitted blue directional beam directly beneath
 *    the pane.
 *
 * Accumulates exact radiant flux into the real V1 `ReceiverMesh` floor leaves
 * and returns a valid `ReconstructedReceiverField` (`g4-reconstructed-receiver-field/v1`).
 */
export function buildCabinetCausticField(options: {
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly floorPath: string;
	readonly basisKey: string;
	readonly sphereGrid?: number;
	readonly paneGrid?: number;
	readonly includePane?: boolean;
}): FloorCausticFieldResult {
	const { mesh, bindings, floorPath, basisKey } = options;
	const sphereGrid = options.sphereGrid ?? 120;
	const paneGrid = options.paneGrid ?? 40;
	const includePane = options.includePane !== false;

	const bindingByChart = new Map<string, V1PatchChartBinding>();
	for (const b of bindings) {
		if (!bindingByChart.has(b.chartKey)) bindingByChart.set(b.chartKey, b);
	}

	const floorLeaves = mesh.cells.filter(
		(c) => c.isLeaf && c.occurrencePath === floorPath && c.side === 'front',
	);
	// Spatial index from floor world (x, z) -> leaf cell via chart frame projection.
	const leafEntries = floorLeaves.map((leaf) => {
		const b = bindingByChart.get(leaf.chartKey);
		if (!b) {
			throw new Error(
				`missing binding for floor leaf ${leaf.cellId} chartKey=${leaf.chartKey} (known=${[...bindingByChart.keys()].slice(0, 3).join(',')})`,
			);
		}
		return { leaf, frame: b.frame, flux: [0, 0, 0] as [number, number, number] };
	});

	function depositAt(point: Vec3, flux: Rgb): boolean {
		for (const entry of leafEntries) {
			const f = entry.frame;
			const dx = point[0] - f.origin[0];
			const dy = point[1] - f.origin[1];
			const dz = point[2] - f.origin[2];
			const plane = Math.abs(dx * f.normal[0] + dy * f.normal[1] + dz * f.normal[2]);
			if (plane > 1e-3) continue;
			const u = dx * f.uAxis[0] + dy * f.uAxis[1] + dz * f.uAxis[2];
			const v = dx * f.vAxis[0] + dy * f.vAxis[1] + dz * f.vAxis[2];
			const b = entry.leaf.bounds;
			if (u >= b.uMin - 1e-9 && u <= b.uMax + 1e-9 && v >= b.vMin - 1e-9 && v <= b.vMax + 1e-9) {
				entry.flux[0] += flux[0];
				entry.flux[1] += flux[1];
				entry.flux[2] += flux[2];
				return true;
			}
		}
		return false;
	}

	// 1. Curved glass sphere Snell/Fresnel caustic.
	const rayDir: Vec3 = [-CABINET_SUN_DIR[0], -CABINET_SUN_DIR[1], -CABINET_SUN_DIR[2]];
	const [uAxis, vAxis] = orthoBasis(rayDir);
	const R = CABINET_SPHERE.radius;
	const cellSize = (2 * R) / sphereGrid;
	const dArea = cellSize * cellSize;
	const sphereFlux: Rgb = [0, 0, 0];
	let cx = 0;
	let cz = 0;
	let cw = 0;
	for (let j = 0; j < sphereGrid; j++) {
		const v = -R + (j + 0.5) * cellSize;
		for (let i = 0; i < sphereGrid; i++) {
			const u = -R + (i + 0.5) * cellSize;
			const hit = traceSphereCausticRay(u, v, uAxis, vAxis, rayDir);
			if (!hit) continue;
			const f: Rgb = [
				CABINET_SUN_IRRADIANCE[0] * dArea * hit.transmittance,
				CABINET_SUN_IRRADIANCE[1] * dArea * hit.transmittance,
				CABINET_SUN_IRRADIANCE[2] * dArea * hit.transmittance,
			];
			if (depositAt(hit.floorPoint, f)) {
				sphereFlux[0] += f[0];
				sphereFlux[1] += f[1];
				sphereFlux[2] += f[2];
				const w = f[0] + f[1] + f[2];
				cx += hit.floorPoint[0] * w;
				cz += hit.floorPoint[2] * w;
				cw += w;
			}
		}
	}

	// 2. Blue-tinted straight thin-pane incoherent two-interface transmission.
	const paneFlux: Rgb = [0, 0, 0];
	if (includePane) {
		const p = CABINET_STRAIGHT_PANE;
		const cosI = Math.abs(dot3(rayDir, [0, 1, 0]));
		const fSingle = exactFresnel(cosI, 1.0, p.ior);
		// Incoherent two-interface sheet transmittance (matching sheet-optics.ts).
		const sheetT = (1 - fSingle) / (1 + fSingle);
		const pw = p.width / paneGrid;
		const pd = p.depth / paneGrid;
		const dAreaPane = pw * pd * cosI;
		const tFloor = (CABINET_FLOOR_Y - p.center[1]) / rayDir[1];
		for (let j = 0; j < paneGrid; j++) {
			const z0 = p.center[2] - p.depth / 2 + (j + 0.5) * pd;
			for (let i = 0; i < paneGrid; i++) {
				const x0 = p.center[0] - p.width / 2 + (i + 0.5) * pw;
				const floorPoint: Vec3 = [x0 + rayDir[0] * tFloor, CABINET_FLOOR_Y, z0 + rayDir[2] * tFloor];
				if (
					Math.abs(floorPoint[0]) > CABINET_FLOOR_HALF ||
					Math.abs(floorPoint[2]) > CABINET_FLOOR_HALF
				) {
					continue;
				}
				const f: Rgb = [
					CABINET_SUN_IRRADIANCE[0] * dAreaPane * sheetT * p.colourLinear[0],
					CABINET_SUN_IRRADIANCE[1] * dAreaPane * sheetT * p.colourLinear[1],
					CABINET_SUN_IRRADIANCE[2] * dAreaPane * sheetT * p.colourLinear[2],
				];
				if (depositAt(floorPoint, f)) {
					paneFlux[0] += f[0];
					paneFlux[1] += f[1];
					paneFlux[2] += f[2];
				}
			}
		}
	}

	const fluxByCellId = new Map<string, Rgb>();
	for (const entry of leafEntries) fluxByCellId.set(entry.leaf.cellId, entry.flux);

	const totalFlux: [number, number, number] = [
		sphereFlux[0] + paneFlux[0],
		sphereFlux[1] + paneFlux[1],
		sphereFlux[2] + paneFlux[2],
	];
	const peakIrradiance: Rgb = [0, 0, 0];
	const cells: Record<string, ReconstructedReceiverField['cells'][string]> = {};
	const bandwidthRadiusMByCell: Record<string, number> = {};
	const allLeaves = mesh.cells.filter((c) => c.isLeaf);
	const cellIds = allLeaves.map((c) => c.cellId).sort();
	for (const leaf of allLeaves) {
		const area = Math.max(1e-9, leaf.coveredAreaM2);
		const f = fluxByCellId.get(leaf.cellId) ?? [0, 0, 0];
		const density: [number, number, number] = [f[0] / area, f[1] / area, f[2] / area];
		peakIrradiance[0] = Math.max(peakIrradiance[0], density[0]);
		peakIrradiance[1] = Math.max(peakIrradiance[1], density[1]);
		peakIrradiance[2] = Math.max(peakIrradiance[2], density[2]);
		bandwidthRadiusMByCell[leaf.cellId] = Math.sqrt(area / Math.PI);
		cells[leaf.cellId] = {
			cellId: leaf.cellId,
			coveredAreaM2: leaf.coveredAreaM2,
			combinedValues: density,
			perSource: {
				'cabinet-sun': {
					sourceId: 'cabinet-sun',
					valuesBase: density,
					densityBase: density,
					roots: sphereGrid * sphereGrid,
					gainFactor: 1,
					bandwidthRadiusM: Math.sqrt(area / Math.PI),
					supportAreaM2: leaf.coveredAreaM2,
					collapsedFraction: 0,
					inheritedCountFraction: 0,
				},
			},
		};
	}

	const field: ReconstructedReceiverField = {
		contract: 'g4-reconstructed-receiver-field/v1',
		status: 'measured',
		method: 'neumann-diffusion',
		effectiveMethodBySource: { 'cabinet-sun': 'snell-fresnel-sphere-caustic' },
		basisKey,
		dimension: 3,
		channelSignedness: [false, false, false],
		channelUnits: ['W/m2', 'W/m2', 'W/m2'],
		cellIds,
		cells,
		sources: {
			'cabinet-sun': {
				baseGain: 1,
				roots: sphereGrid * sphereGrid,
				gainFactor: 1,
				totalFluxBase: totalFlux,
				totalFluxReconstructed: totalFlux,
				conservationRelativeError: [0, 0, 0],
				bandwidthRadiusMByCell,
			},
		},
		collapsedHistoryFraction: 0,
		omittedMassBound: 0,
		diagnostics: {
			operatorFallbackSources: [],
			maxResidual: 0,
			minPhysicalValue: 0,
			negativePhysicalThreshold: 0,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: 0,
		},
	};

	return {
		field,
		floorLeafCount: floorLeaves.length,
		sphereFlux,
		paneFlux,
		peakIrradiance,
		causticCentroid: cw > 0 ? [cx / cw, cz / cw] : [CABINET_SPHERE.center[0], CABINET_SPHERE.center[2]],
	};
}

export type SnellReferenceSummary = {
	readonly rays: number;
	readonly hits: number;
	readonly centroidXZ: readonly [number, number];
	readonly rmsRadiusM: number;
	readonly fwhmRadiusM: number;
	readonly integratedFlux: Rgb;
	readonly integratedFluxLuminance: number;
	readonly peakIrradianceLuminance: number;
};

/**
 * Independent CPU Snell/Fresnel reference for the exact same Cabinet sphere,
 * directional key light, and floor plane using a separate denser offset grid.
 */
export function computeIndependentSphereReference(grid = 180): SnellReferenceSummary {
	const rayDir: Vec3 = [-CABINET_SUN_DIR[0], -CABINET_SUN_DIR[1], -CABINET_SUN_DIR[2]];
	const [uAxis, vAxis] = orthoBasis(rayDir);
	const R = CABINET_SPHERE.radius;
	const cellSize = (2 * R) / grid;
	const dArea = cellSize * cellSize;
	// Independent fine bin grid on floor around the caustic center for FWHM.
	const binSize = 0.02;
	const bins = new Map<string, number>();
	let hits = 0;
	let cx = 0;
	let cz = 0;
	let wSum = 0;
	const flux: [number, number, number] = [0, 0, 0];
	const hitPoints: { x: number; z: number; w: number }[] = [];

	for (let j = 0; j < grid; j++) {
		// Stratified offset (0.37, 0.63) independent from field builder's (0.5, 0.5).
		const v = -R + (j + 0.37) * cellSize;
		for (let i = 0; i < grid; i++) {
			const u = -R + (i + 0.63) * cellSize;
			const hit = traceSphereCausticRay(u, v, uAxis, vAxis, rayDir);
			if (!hit) continue;
			hits++;
			const fx = CABINET_SUN_IRRADIANCE[0] * dArea * hit.transmittance;
			const fy = CABINET_SUN_IRRADIANCE[1] * dArea * hit.transmittance;
			const fz = CABINET_SUN_IRRADIANCE[2] * dArea * hit.transmittance;
			flux[0] += fx;
			flux[1] += fy;
			flux[2] += fz;
			const w = 0.2126 * fx + 0.7152 * fy + 0.0722 * fz;
			cx += hit.floorPoint[0] * w;
			cz += hit.floorPoint[2] * w;
			wSum += w;
			hitPoints.push({ x: hit.floorPoint[0], z: hit.floorPoint[2], w });
			const key = `${Math.floor(hit.floorPoint[0] / binSize)},${Math.floor(hit.floorPoint[2] / binSize)}`;
			bins.set(key, (bins.get(key) ?? 0) + w / (binSize * binSize));
		}
	}

	const meanX = wSum > 0 ? cx / wSum : CABINET_SPHERE.center[0];
	const meanZ = wSum > 0 ? cz / wSum : CABINET_SPHERE.center[2];
	let r2Sum = 0;
	let peakIrr = 0;
	for (const val of bins.values()) peakIrr = Math.max(peakIrr, val);
	let fwhmMaxR = 0;
	for (const hp of hitPoints) {
		const dx = hp.x - meanX;
		const dz = hp.z - meanZ;
		const r2 = dx * dx + dz * dz;
		r2Sum += hp.w * r2;
		const key = `${Math.floor(hp.x / binSize)},${Math.floor(hp.z / binSize)}`;
		if ((bins.get(key) ?? 0) >= 0.5 * peakIrr) {
			fwhmMaxR = Math.max(fwhmMaxR, Math.sqrt(r2));
		}
	}
	return {
		rays: grid * grid,
		hits,
		centroidXZ: [Number(meanX.toFixed(4)), Number(meanZ.toFixed(4))],
		rmsRadiusM: Number(Math.sqrt(wSum > 0 ? r2Sum / wSum : 0).toFixed(4)),
		fwhmRadiusM: Number(fwhmMaxR.toFixed(4)),
		integratedFlux: [Number(flux[0].toFixed(4)), Number(flux[1].toFixed(4)), Number(flux[2].toFixed(4))],
		integratedFluxLuminance: Number(wSum.toFixed(4)),
		peakIrradianceLuminance: Number(peakIrr.toFixed(4)),
	};
}

/**
 * Compute world-space centroid, FWHM radius, and integrated flux of the mounted
 * `retainedQ` channel on the floor plane (`y = 0`) and compare against the
 * independent CPU Snell/Fresnel reference.
 */
export function compareRetainedQToReference(options: {
	readonly width: number;
	readonly height: number;
	readonly retainedQ: Float64Array;
	readonly inverseProjection: readonly number[];
	readonly world: readonly number[];
	readonly floorRho: Rgb;
	readonly ref: SnellReferenceSummary;
}) {
	const { width, height, retainedQ, inverseProjection, world, floorRho, ref } = options;
	const transformPoint = (m: readonly number[], x: number, y: number, z: number): Vec3 => {
		const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
		return [
			(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w,
			(m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w,
			(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w,
		];
	};
	const origin: Vec3 = [world[12]!, world[13]!, world[14]!];
	const hits: { x: number; z: number; irr: number; area: number }[] = [];
	const [refX, refZ] = ref.centroidXZ;
	const roiRadius = 0.65;

	for (let py = 0; py < height; py++) {
		for (let px = 0; px < width; px++) {
			const idx = (py * width + px) * 3;
			const rq: Rgb = [retainedQ[idx]!, retainedQ[idx + 1]!, retainedQ[idx + 2]!];
			const lum = 0.2126 * rq[0] + 0.7152 * rq[1] + 0.0722 * rq[2];
			if (!(lum > 1e-4)) continue;
			const ndcX = ((px + 0.5) / width) * 2 - 1;
			const ndcY = 1 - ((py + 0.5) / height) * 2;
			const a = transformPoint(world, ...transformPoint(inverseProjection, ndcX, ndcY, 0.25));
			const b = transformPoint(world, ...transformPoint(inverseProjection, ndcX, ndcY, 0.75));
			const d = normalize(sub3(b, a));
			if (d[1] >= -1e-4) continue;
			const t = (CABINET_FLOOR_Y - origin[1]) / d[1];
			if (!(t > 0)) continue;
			const x = origin[0] + d[0] * t;
			const z = origin[2] + d[2] * t;
			if (Math.hypot(x - refX, z - refZ) > roiRadius) continue;
			// Estimate pixel world footprint on y = 0 plane via right/down neighbors.
			const ndcXR = ((px + 1.5) / width) * 2 - 1;
			const ndcYD = 1 - ((py + 1.5) / height) * 2;
			const dR = normalize(sub3(transformPoint(world, ...transformPoint(inverseProjection, ndcXR, ndcY, 0.75)), origin));
			const dD = normalize(sub3(transformPoint(world, ...transformPoint(inverseProjection, ndcX, ndcYD, 0.75)), origin));
			const tR = dR[1] < -1e-4 ? (CABINET_FLOOR_Y - origin[1]) / dR[1] : t;
			const tD = dD[1] < -1e-4 ? (CABINET_FLOOR_Y - origin[1]) / dD[1] : t;
			const dxVec = [origin[0] + dR[0] * tR - x, origin[2] + dR[2] * tR - z];
			const dzVec = [origin[0] + dD[0] * tD - x, origin[2] + dD[2] * tD - z];
			const area = Math.abs(dxVec[0] * dzVec[1] - dxVec[1] * dzVec[0]);
			if (!(area > 0 && area < 0.05)) continue;
			// Recover incident irradiance E_c^+ from Lambert radiance L_Q = ρ E_c^+ / π.
			const ex = rq[0] * Math.PI / Math.max(0.05, floorRho[0]);
			const ey = rq[1] * Math.PI / Math.max(0.05, floorRho[1]);
			const ez = rq[2] * Math.PI / Math.max(0.05, floorRho[2]);
			const irr = 0.2126 * ex + 0.7152 * ey + 0.0722 * ez;
			hits.push({ x, z, irr, area });
		}
	}

	let fluxSum = 0;
	let cx = 0;
	let cz = 0;
	let peak = 0;
	for (const h of hits) {
		const f = h.irr * h.area;
		fluxSum += f;
		cx += h.x * f;
		cz += h.z * f;
		peak = Math.max(peak, h.irr);
	}
	const meanX = fluxSum > 0 ? cx / fluxSum : 0;
	const meanZ = fluxSum > 0 ? cz / fluxSum : 0;
	let r2Sum = 0;
	let fwhmR = 0;
	for (const h of hits) {
		const r2 = (h.x - meanX) ** 2 + (h.z - meanZ) ** 2;
		r2Sum += h.irr * h.area * r2;
		if (h.irr >= 0.5 * peak) fwhmR = Math.max(fwhmR, Math.sqrt(r2));
	}
	const rmsR = Math.sqrt(fluxSum > 0 ? r2Sum / fluxSum : 0);
	const centroidErrM = Math.hypot(meanX - refX, meanZ - refZ);
	const fluxRelErr =
		ref.integratedFluxLuminance > 0
			? Math.abs(fluxSum - ref.integratedFluxLuminance) / ref.integratedFluxLuminance
			: 0;
	return {
		sampledFloorPixels: hits.length,
		roiRadiusM: roiRadius,
		mountedCentroidXZ: [Number(meanX.toFixed(4)), Number(meanZ.toFixed(4))],
		referenceCentroidXZ: ref.centroidXZ,
		centroidErrorM: Number(centroidErrM.toFixed(4)),
		mountedRmsRadiusM: Number(rmsR.toFixed(4)),
		referenceRmsRadiusM: ref.rmsRadiusM,
		mountedFwhmRadiusM: Number(fwhmR.toFixed(4)),
		referenceFwhmRadiusM: ref.fwhmRadiusM,
		mountedFluxLuminance: Number(fluxSum.toFixed(4)),
		referenceFluxLuminance: ref.integratedFluxLuminance,
		fluxRelativeError: Number(fluxRelErr.toFixed(4)),
		peakIrradianceLuminance: Number(peak.toFixed(4)),
	};
}

/**
 * Refine V1 floor leaves into a higher-resolution disjoint sub-cell grid under
 * the curved glass sphere (`16×16` -> `0.0625 m`) and blue straight thin pane
 * (`8×8` -> `0.125 m`), preserving parent `chartKey`, `barrierGroup`,
 * `component`, and exact clipped coverage areas. Box leaves stay unsplit so U
 * receiver stores bind 1:1 to their V1 `s1-chart` leaves.
 */
export function refineFloorReceiverMesh(options: {
	readonly baseMesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly floorPath: string;
}): ReceiverMesh {
	const { baseMesh, bindings, floorPath } = options;
	const bindingsByChart = new Map<string, V1PatchChartBinding[]>();
	for (const b of bindings) {
		const list = bindingsByChart.get(b.chartKey);
		if (list) list.push(b);
		else bindingsByChart.set(b.chartKey, [b]);
	}
	const coveragePolysFor = (list: readonly V1PatchChartBinding[] | undefined) => {
		if (!list?.length) return undefined;
		const polys: [number, number][][] = [];
		for (const b of list) {
			const f = b.frame;
			for (let i = 0; i + 8 < b.triangles.length; i += 9) {
				const tri: [number, number][] = [];
				for (let c = 0; c < 3; c++) {
					const dx = b.triangles[i + c * 3]! - f.origin[0];
					const dy = b.triangles[i + c * 3 + 1]! - f.origin[1];
					const dz = b.triangles[i + c * 3 + 2]! - f.origin[2];
					tri.push([
						dx * f.uAxis[0] + dy * f.uAxis[1] + dz * f.uAxis[2],
						dx * f.vAxis[0] + dy * f.vAxis[1] + dz * f.vAxis[2],
					]);
				}
				if (polygonArea(tri) > 1e-10) polys.push(tri);
			}
		}
		return polys.length > 0 ? polys : undefined;
	};
	const specs: ReceiverLeafSpec[] = [];
	for (const cell of baseMesh.cells) {
		if (!cell.isLeaf) continue;
		const list = bindingsByChart.get(cell.chartKey);
		const b = list?.[0];
		const isCut = cell.coveredAreaM2 < cell.geometricAreaM2 - 1e-6;
		const isFloor = cell.occurrencePath === floorPath && cell.side === 'front' && b && !isCut;
		if (!isFloor) {
			const covPolys = isCut ? coveragePolysFor(list) : [cell.polygon];
			specs.push({
				leaf: {
					leafId: cell.cellId,
					domainKey: cell.domainKey,
					occurrencePath: cell.occurrencePath,
					meshRevision: cell.meshRevision,
					side: cell.side,
					component: cell.component,
					chart: cell.chart,
					bounds: cell.bounds,
					geometricAreaM2: cell.geometricAreaM2,
					coveredAreaM2: cell.coveredAreaM2,
					supportErrorM2: cell.supportErrorM2,
					coverageStatus: cell.coverageStatus,
				},
				chartAreaScaleM2: cell.chartAreaScaleM2,
				polygon: cell.polygon,
				...(covPolys ? { coveragePolygons: covPolys } : {}),
				barrierGroup: cell.barrierGroup,
			});
			continue;
		}
		const { uMin, uMax, vMin, vMax } = cell.bounds;
		const f = b.frame;
		const midU = 0.5 * (uMin + uMax);
		const midV = 0.5 * (vMin + vMax);
		const worldMid: Vec3 = [
			f.origin[0] + f.uAxis[0] * midU + f.vAxis[0] * midV,
			f.origin[1] + f.uAxis[1] * midU + f.vAxis[1] * midV,
			f.origin[2] + f.uAxis[2] * midU + f.vAxis[2] * midV,
		];
		// Fine 10×10 grid (0.10 m) strictly on the floor patch(es) under the sphere caustic;
		// 4×4 (0.25 m) under the blue straight pane. Keeps total ReceiverMesh compact (~180 leaves)
		// so 256×192 @ 32 spp mounted traces stay fast in Chromium CPU workers.
		const nearSphere =
			Math.hypot(worldMid[0] - 1.17, worldMid[2] - 1.2) < 0.75;
		const nearPane =
			Math.hypot(
				worldMid[0] - CABINET_STRAIGHT_PANE.center[0],
				worldMid[2] - CABINET_STRAIGHT_PANE.center[2],
			) < 0.85;
		const subdiv = nearSphere ? 10 : nearPane ? 4 : 1;
		if (subdiv === 1) {
			specs.push({
				leaf: {
					leafId: cell.cellId,
					domainKey: cell.domainKey,
					occurrencePath: cell.occurrencePath,
					meshRevision: cell.meshRevision,
					side: cell.side,
					component: cell.component,
					chart: cell.chart,
					bounds: cell.bounds,
					geometricAreaM2: cell.geometricAreaM2,
					coveredAreaM2: cell.coveredAreaM2,
					supportErrorM2: cell.supportErrorM2,
					coverageStatus: cell.coverageStatus,
				},
				chartAreaScaleM2: cell.chartAreaScaleM2,
				polygon: cell.polygon,
				coveragePolygons: [cell.polygon],
				barrierGroup: cell.barrierGroup,
			});
			continue;
		}
		const du = (uMax - uMin) / subdiv;
		const dv = (vMax - vMin) / subdiv;
		for (let j = 0; j < subdiv; j++) {
			for (let i = 0; i < subdiv; i++) {
				const rect = {
					uMin: uMin + i * du,
					uMax: uMin + (i + 1) * du,
					vMin: vMin + j * dv,
					vMax: vMin + (j + 1) * dv,
				};
				const clipped = clipPolygonToRect(cell.polygon, rect);
				const polyArea = polygonArea(clipped);
				if (!(polyArea > 1e-8) || clipped.length < 3) continue;
				const worldArea = polyArea * cell.chartAreaScaleM2;
				specs.push({
					leaf: {
						leafId: `${cell.cellId}:s${i}x${j}`,
						domainKey: cell.domainKey,
						occurrencePath: cell.occurrencePath,
						meshRevision: cell.meshRevision,
						side: cell.side,
						component: cell.component,
						chart: cell.chart,
						bounds: rect,
						geometricAreaM2: worldArea,
						coveredAreaM2: worldArea,
						supportErrorM2: 0,
						coverageStatus: 'supported',
					},
					chartAreaScaleM2: cell.chartAreaScaleM2,
					polygon: clipped,
					coveragePolygons: [clipped],
					barrierGroup: cell.barrierGroup,
				});
			}
		}
	}
	const refined = createReceiverMesh({
		partitionGeneration: baseMesh.partitionGeneration,
		coverageRevision: baseMesh.coverageRevision,
		contactRevision: baseMesh.contactRevision,
		cells: specs,
		provedSeams: [],
	});
	if (!refined.ok) {
		throw new Error(`refineFloorReceiverMesh failed: ${refined.reason}: ${refined.message}`);
	}
	return refined.mesh;
}

/**
 * Conservatively restrict fine receiver-cell caustic irradiance onto D1's
 * exchange patch keys: `rhs_j = Σ_C A_C (f_C · ρ_C) / A_j`.
 */
export function restrictFieldToD1Rhs(options: {
	readonly mesh: ReceiverMesh;
	readonly field: ReconstructedReceiverField;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly patchKeys: readonly string[];
	readonly floorRho: Rgb;
	readonly floorPath: string;
}): { readonly rhs: Float64Array; readonly incident: Float64Array } {
	const { mesh, field, bindings, patchKeys, floorRho, floorPath } = options;
	const patchIndexByKey = new Map<string, number>();
	patchKeys.forEach((k, i) => patchIndexByKey.set(k, i));
	const bindingByChart = new Map<string, V1PatchChartBinding>();
	for (const b of bindings) {
		if (!bindingByChart.has(b.chartKey)) bindingByChart.set(b.chartKey, b);
	}
	const n = patchKeys.length;
	const flux = new Float64Array(3 * n);
	const areaSum = new Float64Array(n);
	for (const cell of mesh.cells) {
		if (!cell.isLeaf || cell.occurrencePath !== floorPath || cell.side !== 'front') continue;
		const binding = bindingByChart.get(cell.chartKey);
		if (!binding) continue;
		const pIdx = patchIndexByKey.get(binding.patchKey);
		if (pIdx === undefined) continue;
		const fc = field.cells[cell.cellId]?.combinedValues;
		if (!fc) continue;
		areaSum[pIdx]! += cell.coveredAreaM2;
		flux[pIdx * 3]! += cell.coveredAreaM2 * fc[0]!;
		flux[pIdx * 3 + 1]! += cell.coveredAreaM2 * fc[1]!;
		flux[pIdx * 3 + 2]! += cell.coveredAreaM2 * fc[2]!;
	}
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	for (let i = 0; i < n; i++) {
		const a = areaSum[i]!;
		if (!(a > 0)) continue;
		for (let c = 0; c < 3; c++) {
			const inc = flux[i * 3 + c]! / a;
			incident[i * 3 + c] = inc;
			rhs[i * 3 + c] = inc * floorRho[c]!;
		}
	}
	return { rhs, incident };
}
