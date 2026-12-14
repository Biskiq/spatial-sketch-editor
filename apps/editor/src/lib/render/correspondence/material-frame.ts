/**
 * C1 · S1 correspondence bridge to construction-aware 3D material frames.
 *
 * Consumes S1 `SurfaceAnswer` (`trace-correspondence.ts`) without guessing or
 * reconstructing orientation from positions. Reports explicit orientation
 * status (`defined`, `ambiguous-roll`, `undefined-orientation`) and evaluates
 * the surface tangent at the hit.
 */
import {
	revolveTriangleChart,
	revolveTurningAxis,
	type FormChartFrame,
	type FormMesh,
} from '@portfolio/geometry-core';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { surfaceKey } from '@portfolio/layout-core/plan';
import type { SceneSurfaceRef } from '@portfolio/project-model/scene';
import {
	evaluateSolidWoodTangent,
	resolveMaterialFrame,
	type ConstructionFrameHints,
	type MaterialFrameBinding,
	type ResolvedMaterialFrame,
	type SolidWoodRecipe,
	type SolidWoodTangentEval,
} from '@portfolio/project-model/materials';
import {
	lazySolidWoodContext,
	type LazySolidWoodContext,
	type SolidWoodRenderContext,
} from '$lib/render/materials/solid-wood-plan';
import { countWork } from '@portfolio/layout-core/kernel';
import {
	layoutWallChart,
	type LayoutChartRefusal,
	type LayoutWallChart,
} from './layout-correspondence';
import { layoutWallAnswer } from './layout-surface-answers';
import type { SurfaceAnswer } from './trace-correspondence';
import { formSurfaceAnswer } from './trace-participants';

export type Vec3 = readonly [number, number, number];

function normalizeOrUndefined(v: Vec3 | undefined): Vec3 | undefined {
	if (v === undefined) return undefined;
	const len = Math.hypot(v[0], v[1], v[2]);
	if (!Number.isFinite(len) || len <= 1e-8) return undefined;
	return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Convert an S1 `SurfaceAnswer` into pure `ConstructionFrameHints`.
 * Revision-local or refused answers advertise no defined construction axes.
 */
export function constructionFrameHintsFromSurfaceAnswer(
	answer: SurfaceAnswer,
): ConstructionFrameHints {
	if (answer.kind === 'refused') return { defined: [] };

	const defined = new Set<string>(answer.hints?.defined ?? []);
	let extrusionAxis: Vec3 | undefined;
	let referenceAxis: Vec3 | undefined;
	let segmentAxis: Vec3 | undefined;
	let chainageAxis: Vec3 | undefined;
	let heightAxis: Vec3 | undefined;
	let turningAxis: Vec3 | undefined;

	if (answer.owner === 'form') {
		extrusionAxis = normalizeOrUndefined(answer.hints.extrusionAxis);
		if (defined.has('profile-plane')) {
			referenceAxis = normalizeOrUndefined(answer.dPda);
		}
		if (defined.has('segment')) {
			segmentAxis = normalizeOrUndefined(answer.dPda);
		}
		// S2: a turned role advertises its authored turning axis, so a stock grain
		// can follow the lathe axis and the meridian tangent. At a pole the answer
		// advertises neither an angle nor a meridian tangent.
		if (defined.has('turning')) {
			turningAxis = normalizeOrUndefined(answer.hints.turningAxis);
		}
	} else if (answer.owner === 'layout') {
		if (answer.kind === 'persistent') {
			if (answer.chartKind === 'wall-development') {
				defined.add('chainage');
				defined.add('height');
				chainageAxis = normalizeOrUndefined(answer.dPda);
				heightAxis = normalizeOrUndefined(answer.dPdb);
			} else {
				// Region horizontal X / -Z faces carry a defined plane reference.
				defined.add('profile-plane');
				referenceAxis = normalizeOrUndefined(answer.dPda);
			}
		} else {
			// Revision-local reveals/edges advertise no persistent construction orientation.
			defined.clear();
		}
	} else if (answer.owner === 'import') {
		// Imported meshes have no semantic construction axes unless authored via rigid-local.
		defined.clear();
	}

	return {
		defined: [...defined],
		...(extrusionAxis === undefined ? {} : { extrusionAxis }),
		...(referenceAxis === undefined ? {} : { referenceAxis }),
		...(segmentAxis === undefined ? {} : { segmentAxis }),
		...(chainageAxis === undefined ? {} : { chainageAxis }),
		...(heightAxis === undefined ? {} : { heightAxis }),
		...(turningAxis === undefined ? {} : { turningAxis }),
	};
}

export type SurfaceMaterialFrameResolution = {
	readonly hints: ConstructionFrameHints;
	readonly frame: ResolvedMaterialFrame;
	readonly tangent: SolidWoodTangentEval | null;
};

/**
 * Resolve the material frame and surface tangent at an S1 `SurfaceAnswer`.
 */
export function resolveSurfaceMaterialFrame(
	answer: SurfaceAnswer,
	recipe: SolidWoodRecipe,
	binding: MaterialFrameBinding | undefined,
	transformParity: 1 | -1 = 1,
): SurfaceMaterialFrameResolution {
	const hints = constructionFrameHintsFromSurfaceAnswer(answer);
	const frame = resolveMaterialFrame(recipe.stockFrame, binding, hints);
	if (answer.kind === 'refused') {
		return { hints, frame, tangent: null };
	}
	const m = frame.invBasis;
	const rel: Vec3 = [
		answer.position[0] - frame.originMeters[0],
		answer.position[1] - frame.originMeters[1],
		answer.position[2] - frame.originMeters[2],
	];
	const stockCoord: Vec3 = [
		m[0] * rel[0] + m[3] * rel[1] + m[6] * rel[2],
		m[1] * rel[0] + m[4] * rel[1] + m[7] * rel[2],
		m[2] * rel[0] + m[5] * rel[1] + m[8] * rel[2],
	];
	const tangent = evaluateSolidWoodTangent(
		recipe.tangentField.mode,
		recipe.tangentField.anisotropyStrength,
		frame.fibreUnit,
		stockCoord,
		answer.normal,
		(answer.chartParity * transformParity) as 1 | -1,
		frame.radial,
		frame.tangential,
	);
	return { hints, frame, tangent };
}

const wallChartCache = new WeakMap<
	CompiledLayoutGeometry,
	Map<string, LayoutWallChart | LayoutChartRefusal>
>();

function cachedWallChart(
	geometry: CompiledLayoutGeometry,
	wallId: string,
): LayoutWallChart | LayoutChartRefusal {
	let byWall = wallChartCache.get(geometry);
	if (byWall === undefined) {
		byWall = new Map();
		wallChartCache.set(geometry, byWall);
	}
	let entry = byWall.get(wallId);
	if (entry === undefined) {
		entry = layoutWallChart(geometry, wallId);
		byWall.set(wallId, entry);
	}
	return entry;
}

type FormSegmentScan = {
	readonly direction: Vec3;
	readonly straight: boolean;
	readonly loops: number;
};

/** Everything the Form adapter reads from S1, scanned once per immutable evaluated mesh. */
type FormScan = {
	readonly refused: boolean;
	readonly extrusionAxis?: Vec3;
	/** Profile-plane `∂P/∂a` direction, present only when every cap agrees. */
	readonly referenceAxis?: Vec3;
	readonly segments: ReadonlyMap<number, FormSegmentScan>;
	/** Qualified rectangular cuboid (axis-aligned rectangle outline, no holes). */
	readonly box?: { readonly halfExtents: Vec3; readonly center: Vec3 };
};

const DIRECTION_AGREEMENT = 1 - 1e-6;
const formScanCache = new WeakMap<FormMesh, Map<string, FormScan>>();

function agree(a: Vec3, b: Vec3): boolean {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] >= DIRECTION_AGREEMENT;
}

function axisAligned(v: Vec3): boolean {
	return Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) >= DIRECTION_AGREEMENT;
}

function scanFormMesh(mesh: FormMesh, frame: FormChartFrame): FormScan {
	const key = `${frame.plane}|${frame.extent}|${frame.scale.join(',')}`;
	let byFrame = formScanCache.get(mesh);
	if (byFrame === undefined) {
		byFrame = new Map();
		formScanCache.set(mesh, byFrame);
	}
	const cached = byFrame.get(key);
	if (cached !== undefined) return cached;

	countWork('material:solid-wood-form-scan');
	const evalPoint = formSurfaceAnswer(mesh, frame);
	const triCount = Math.floor(mesh.indices.length / 3);
	const center: readonly [number, number, number] = [1 / 3, 1 / 3, 1 / 3];
	let refused = false;
	let extrusionAxis: Vec3 | undefined;
	let extrusionAgrees = true;
	let referenceAxis: Vec3 | undefined;
	let referenceAgrees = true;
	const segments = new Map<number, { direction: Vec3; straight: boolean; loops: Set<number> }>();
	const outerSegments = new Set<number>();
	let hasHole = false;

	for (let tri = 0; tri < triCount && !refused; tri += 1) {
		const ans = evalPoint(tri, center, 0);
		if (ans.kind === 'refused') {
			// Degenerate slivers carry no direction; anything else means no chart.
			if (ans.code !== 'degenerate') refused = true;
			continue;
		}
		if (ans.owner !== 'form' || ans.kind !== 'persistent') continue;
		const hints = ans.hints;
		const ex = normalizeOrUndefined(hints?.extrusionAxis);
		if (ex !== undefined) {
			if (extrusionAxis === undefined) extrusionAxis = ex;
			else if (!agree(extrusionAxis, ex)) extrusionAgrees = false;
		}
		const da = normalizeOrUndefined(ans.dPda);
		if (da === undefined) continue;
		if (ans.chartKind === 'profile-plane') {
			if (referenceAxis === undefined) referenceAxis = da;
			else if (!agree(referenceAxis, da)) referenceAgrees = false;
			continue;
		}
		const segment = hints?.segment;
		if (segment === undefined || typeof segment.key !== 'number') continue;
		const segmentKey = segment.key;
		const role = ans.roleKey.split(':');
		const loopKey = Number(role[1]);
		if (ans.orientedSide === 'hole') hasHole = true;
		else outerSegments.add(segmentKey);
		const prior = segments.get(segmentKey);
		if (prior === undefined) {
			segments.set(segmentKey, { direction: da, straight: true, loops: new Set([loopKey]) });
		} else {
			prior.loops.add(loopKey);
			if (!agree(prior.direction, da)) prior.straight = false;
		}
	}

	const segmentScan = new Map<number, FormSegmentScan>();
	for (const [k, v] of segments) {
		segmentScan.set(k, { direction: v.direction, straight: v.straight, loops: v.loops.size });
	}

	let box: FormScan['box'];
	const rectangle =
		!refused &&
		!hasHole &&
		outerSegments.size === 4 &&
		[...outerSegments].every((k) => {
			const seg = segmentScan.get(k)!;
			return seg.straight && seg.loops === 1 && axisAligned(seg.direction);
		});
	if (rectangle) {
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		const pos = mesh.positions;
		for (let i = 0; i < pos.length; i += 3) {
			for (let c = 0; c < 3; c += 1) {
				const v = pos[i + c]!;
				if (v < min[c]!) min[c] = v;
				if (v > max[c]!) max[c] = v;
			}
		}
		if (min.every(Number.isFinite) && max.every(Number.isFinite)) {
			box = {
				halfExtents: [
					0.5 * (max[0]! - min[0]!),
					0.5 * (max[1]! - min[1]!),
					0.5 * (max[2]! - min[2]!),
				],
				center: [0.5 * (max[0]! + min[0]!), 0.5 * (max[1]! + min[1]!), 0.5 * (max[2]! + min[2]!)],
			};
		}
	}

	const scan: FormScan = {
		refused,
		...(extrusionAxis !== undefined && extrusionAgrees && !refused ? { extrusionAxis } : {}),
		...(referenceAxis !== undefined && referenceAgrees && !refused ? { referenceAxis } : {}),
		segments: refused ? new Map() : segmentScan,
		...(box === undefined ? {} : { box }),
	};
	byFrame.set(key, scan);
	return scan;
}

/** Construction hints for one Form binding: every advertised direction is unique on the body. */
function formHints(
	scan: FormScan,
	binding: MaterialFrameBinding | undefined,
): ConstructionFrameHints {
	if (scan.refused) return { defined: [] };
	const defined: string[] = [];
	if (scan.extrusionAxis !== undefined) defined.push('extrusion');
	if (scan.referenceAxis !== undefined) defined.push('profile-plane');
	let segmentAxis: Vec3 | undefined;
	if (
		binding?.mode === 'construction-axis' &&
		binding.axis === 'segment' &&
		binding.segmentKey !== undefined
	) {
		const seg = scan.segments.get(binding.segmentKey);
		// A curved (smooth) segment or a key shared by two loops has no single direction.
		if (seg !== undefined && seg.straight && seg.loops === 1) segmentAxis = seg.direction;
	}
	if (segmentAxis !== undefined) defined.push('segment');
	return {
		defined,
		...(scan.extrusionAxis === undefined ? {} : { extrusionAxis: scan.extrusionAxis }),
		...(scan.referenceAxis === undefined ? {} : { referenceAxis: scan.referenceAxis }),
		...(segmentAxis === undefined ? {} : { segmentAxis }),
	};
}

/**
 * Derive a live `SolidWoodRenderContext` for a native Form from S1's evaluated
 * `formSurfaceAnswer` correspondence. A construction direction is advertised
 * only when it is unique on the whole body: the extrusion axis, the cap
 * profile-plane reference when every cap agrees, and a segment axis only for
 * the authored `segmentKey` of one straight segment. The evaluated mesh already
 * carries `form.scale` (never mirrored, ≥ 0.01) and Forms render with unit
 * transform scale, so evaluation metres are mesh-local positions.
 */
export function solidWoodContextFromFormMesh(input: {
	readonly entityId: string;
	readonly materialFrame?: MaterialFrameBinding;
	readonly mesh: FormMesh;
	readonly frame: FormChartFrame;
}): SolidWoodRenderContext {
	const scan = scanFormMesh(input.mesh, input.frame);
	return {
		...(input.materialFrame === undefined ? {} : { materialFrame: input.materialFrame }),
		hints: formHints(scan, input.materialFrame),
		metricScale: [1, 1, 1],
		memberKey: input.entityId,
		transformParity: 1,
		...(scan.box === undefined
			? {}
			: {
					bevelShape: { kind: 'box', halfExtents: scan.box.halfExtents, center: scan.box.center },
				}),
	};
}

/** One whole-body scan of a turned surface: is its turning axis qualified? */
export type RevolveScan =
	| {
			readonly kind: 'turned';
			readonly turningAxis: Vec3;
			/** Keyed meridian segments present on the body, in authored order. */
			readonly meridianSegments: readonly number[];
			readonly poleTriangles: number;
	  }
	| { readonly kind: 'refused'; readonly reason: string };

const revolveScanCache = new WeakMap<FormMesh, RevolveScan>();

/**
 * Scan a turned body once. The S2 chart is the authority: a triangle that the
 * chart refuses with a real defect refuses the whole body, while a pole is a
 * legitimate degeneracy that removes only the azimuthal direction. The turning
 * axis is unique on any full-turn body, so it is a whole-body construction
 * direction; a meridian tangent is not, because it rotates with θ.
 */
export function scanRevolveMesh(mesh: FormMesh): RevolveScan {
	const cached = revolveScanCache.get(mesh);
	if (cached !== undefined) return cached;
	const revolve = mesh.revolve;
	if (revolve === undefined) {
		const refused: RevolveScan = { kind: 'refused', reason: 'turned mesh carries no meridian provenance' };
		revolveScanCache.set(mesh, refused);
		return refused;
	}
	countWork('material:solid-wood-revolve-scan');
	const segments = new Set<number>();
	let poleTriangles = 0;
	const triangles = Math.floor(mesh.indices.length / 3);
	for (let triangle = 0; triangle < triangles; triangle += 1) {
		const chart = revolveTriangleChart(mesh, triangle);
		if ('kind' in chart) {
			const refused: RevolveScan = { kind: 'refused', reason: chart.code };
			revolveScanCache.set(mesh, refused);
			return refused;
		}
		segments.add(chart.role.segmentKey);
		if (chart.atPole.some(Boolean)) poleTriangles += 1;
	}
	const scan: RevolveScan = {
		kind: 'turned',
		turningAxis: revolveTurningAxis(revolve.axis),
		meridianSegments: [...segments].sort((a, b) => a - b),
		poleTriangles,
	};
	revolveScanCache.set(mesh, scan);
	return scan;
}

/**
 * Derive a live `SolidWoodRenderContext` for a turned body from its S2 chart.
 *
 * The lathe axis is a genuine whole-body construction direction, so a `turning`
 * binding follows the stock the part was turned from. A meridian tangent is not
 * offered as a fixed axis: it rotates with the angle. At a pole the chart
 * advertises no azimuth, so a fixed roll needs an explicit `rollRadians`; that
 * is `ambiguous-roll`, never a fabricated reference. A body whose provenance the
 * chart refuses carries a refusal, so the procedural plan is not built on a
 * guess.
 */
export function revolveContextFromFormMesh(input: {
	readonly entityId: string;
	readonly materialFrame?: MaterialFrameBinding;
	readonly mesh: FormMesh;
	readonly originMeters?: Vec3;
}): SolidWoodRenderContext {
	const base: SolidWoodRenderContext = {
		...(input.materialFrame === undefined ? {} : { materialFrame: input.materialFrame }),
		metricScale: [1, 1, 1],
		memberKey: input.entityId,
		transformParity: 1,
	};
	const scan = scanRevolveMesh(input.mesh);
	if (scan.kind === 'refused') {
		return {
			...base,
			hints: { defined: [] },
			refusal: {
				code: 'unsupported-representation',
				path: '$.form.generator',
				action: `This turned body has no usable surface chart (${scan.reason}).`,
			},
		};
	}
	return {
		...base,
		hints: {
			defined: ['turning'],
			turningAxis: scan.turningAxis,
			originMeters: input.originMeters ?? [0, 0, 0],
		},
	};
}

export function formSolidWoodContext(
	entity: {
		readonly id: string;
		readonly materialFrame?: MaterialFrameBinding;
		readonly form: {
			readonly scale: readonly [number, number, number];
			readonly generator: {
				readonly kind: string;
				readonly axis?: 'x' | 'y' | 'z';
				readonly plane?: 'plan' | 'elevation';
				readonly extent?: number;
			};
		};
	},
	evaluated: { readonly mesh: FormMesh; readonly plane: 'plan' | 'elevation' },
): LazySolidWoodContext {
	return lazySolidWoodContext(entity.materialFrame, () => {
		if (entity.form.generator.kind === 'revolve') {
			return revolveContextFromFormMesh({
				entityId: entity.id,
				materialFrame: entity.materialFrame,
				mesh: evaluated.mesh,
			});
		}
		if (entity.form.generator.kind !== 'extrude') {
			// A family this editor does not build has no construction evidence.
			return {
				...(entity.materialFrame === undefined ? {} : { materialFrame: entity.materialFrame }),
				hints: { defined: [] },
				metricScale: [1, 1, 1],
				memberKey: entity.id,
				transformParity: 1,
			};
		}
		return solidWoodContextFromFormMesh({
			entityId: entity.id,
			materialFrame: entity.materialFrame,
			mesh: evaluated.mesh,
			frame: {
				plane: evaluated.plane,
				extent: entity.form.generator.extent ?? 1,
				scale: entity.form.scale,
			},
		});
	});
}

type WallSideScan =
	| { readonly kind: 'none' }
	| {
			readonly kind: 'wall';
			readonly curved: boolean;
			readonly chainage: Vec3;
			readonly height: Vec3;
			readonly chainageSign: 1 | -1;
			/** World point at intrinsic (chainage 0, height 0): the Wall's construction datum. */
			readonly datum: Vec3;
	  };

const wallSideScanCache = new WeakMap<CompiledLayoutGeometry, Map<string, WallSideScan>>();

function scanWallSide(
	geometry: CompiledLayoutGeometry,
	wallId: string,
	roleKey: string,
): WallSideScan {
	let byRole = wallSideScanCache.get(geometry);
	if (byRole === undefined) {
		byRole = new Map();
		wallSideScanCache.set(geometry, byRole);
	}
	const cached = byRole.get(roleKey);
	if (cached !== undefined) return cached;
	countWork('material:solid-wood-wall-scan');
	const chart = cachedWallChart(geometry, wallId);
	let scan: WallSideScan = { kind: 'none' };
	if (!('kind' in chart)) {
		const bary: readonly [number, number, number] = [1 / 3, 1 / 3, 1 / 3];
		let first: { c: Vec3; h: Vec3; n: Vec3; datum: Vec3 } | undefined;
		let curved = false;
		for (let tri = 0; tri < chart.triangles.length; tri += 1) {
			const role = chart.triangles[tri]!;
			if (role.kind !== 'persistent' || role.roleKey !== roleKey) continue;
			const ans = layoutWallAnswer(chart, tri, bary);
			if (ans.kind !== 'persistent') continue;
			const c = normalizeOrUndefined(ans.dPda);
			const h = normalizeOrUndefined(ans.dPdb);
			const n = normalizeOrUndefined(ans.normal);
			if (c === undefined || h === undefined || n === undefined) continue;
			if (first === undefined) {
				const [a, b] = ans.intrinsic;
				first = {
					c,
					h,
					n,
					datum: [
						ans.position[0] - a * ans.dPda[0] - b * ans.dPdb[0],
						ans.position[1] - a * ans.dPda[1] - b * ans.dPdb[1],
						ans.position[2] - a * ans.dPda[2] - b * ans.dPdb[2],
					],
				};
			} else if (!agree(first.c, c)) {
				curved = true;
			}
		}
		if (first !== undefined) {
			const { c, h, n } = first;
			const cx = n[1] * h[2] - n[2] * h[1];
			const cy = n[2] * h[0] - n[0] * h[2];
			const cz = n[0] * h[1] - n[1] * h[0];
			const chainageSign: 1 | -1 = cx * c[0] + cy * c[1] + cz * c[2] >= 0 ? 1 : -1;
			scan = { kind: 'wall', curved, chainage: c, height: h, chainageSign, datum: first.datum };
		}
	}
	byRole.set(roleKey, scan);
	return scan;
}

/**
 * Derive a live `SolidWoodRenderContext` for a Layout surface from S1's evaluated
 * Wall correspondence. A straight Wall side advertises its chainage and height
 * axes and its chart datum (chainage 0, height 0), so the pith follows the
 * Wall. A curved side evaluates chainage/height bindings in the developed chart
 * (`wall-development`: the mesh UV is the S1 intrinsic metre chart); rigid
 * stock there stays Euclidean, distinct from the developed chart. Horizontal
 * faces advertise their X/-Z plane only.
 */
export function solidWoodContextFromLayoutSurface(input: {
	readonly geometry?: CompiledLayoutGeometry | null;
	readonly surface: SceneSurfaceRef;
	readonly materialFrame?: MaterialFrameBinding;
}): LazySolidWoodContext {
	return lazySolidWoodContext(input.materialFrame, () => layoutContext(input));
}

function layoutContext(input: {
	readonly geometry?: CompiledLayoutGeometry | null;
	readonly surface: SceneSurfaceRef;
	readonly materialFrame?: MaterialFrameBinding;
}): SolidWoodRenderContext {
	const memberKey = surfaceKey(input.surface);
	const base = {
		...(input.materialFrame === undefined ? {} : { materialFrame: input.materialFrame }),
		metricScale: [1, 1, 1] as const,
		memberKey,
	};
	if (input.surface.kind !== 'wall-side') {
		return {
			...base,
			hints: input.geometry
				? { defined: ['profile-plane'], referenceAxis: [1, 0, 0] }
				: { defined: [] },
		};
	}
	const geometry = input.geometry;
	if (!geometry) return { ...base, hints: { defined: [] } };
	const roleKey = surfaceKey({
		kind: 'wall-side',
		wallId: input.surface.wallId,
		side: input.surface.side,
	});
	const scan = scanWallSide(geometry, input.surface.wallId, roleKey);
	if (scan.kind === 'none') return { ...base, hints: { defined: [] } };
	const binding = input.materialFrame;
	const wantsDevelopment =
		binding?.mode === 'construction-axis' &&
		(binding.axis === 'chainage' || binding.axis === 'height');
	if (scan.curved) {
		if (!wantsDevelopment) {
			// Rigid stock (family-default / rigid-local) is still a solid carved in
			// Euclidean metres; a curved side has no single chainage direction.
			return {
				...base,
				coordinateMode: 'euclidean',
				hints: { defined: ['height'], heightAxis: scan.height },
			};
		}
		return {
			...base,
			coordinateMode: 'wall-development',
			chainageSign: scan.chainageSign,
			hints: {
				defined: ['chainage', 'height'],
				chainageAxis: [1, 0, 0],
				heightAxis: [0, 1, 0],
				originMeters: [0, 0, 0],
			},
		};
	}
	return {
		...base,
		coordinateMode: 'euclidean',
		hints: {
			defined: ['chainage', 'height'],
			chainageAxis: scan.chainage,
			heightAxis: scan.height,
			originMeters: scan.datum,
		},
	};
}
