/**
 * V1's admission of analytic surfaces: the one decision every consumer reads.
 *
 * An authored Scene sphere or cylinder registers here with a way to rebind its material.
 * `sync` evaluates the accepted World and binds or unbinds the exact surface; the binding
 * on the drawn material (`exactSurfaceOf`) is then the single truth. V1's capture, the
 * skylight snapshots, the shadow pass and the raster all read it, so no two of them can
 * disagree, and an ineligible solid is triangles for all of them.
 *
 * Eligible: a transform that keeps the solid's kind; a closed inscribed tessellation; a
 * qualified optical-solid medium, or a uniform metal whose diffuse share is exactly zero,
 * with no coat, sheen, texture or procedural node; and clear space around it. A curved
 * face that another surface touches, enters or shares a boundary with needs contact
 * clipping that only the triangle path has. A flat cap does not: whatever lies wholly
 * beyond its plane may touch it, and is clipped by the cap's disc. Moving any other object
 * therefore re-decides the answer.
 */
import {
	Box3,
	FrontSide,
	Matrix4,
	Vector3,
	type BufferAttribute,
	type BufferGeometry,
	type InstancedMesh,
	type Material,
	type Mesh,
	type MeshPhysicalMaterial,
	type Object3D,
} from 'three';
import type { Vec3 } from '../atmosphere/types';
import {
	exactSurfaceOf,
	surfaceProxy,
	type SurfaceProxy,
} from '../resources/exact-surface-material';
import { participants, uncertainCoverage, type SourceMaterial } from '../skylight/participants';
import {
	pointTriangleDistance,
	surfaceSupport,
	worldSurface,
	type AnalyticKind,
	type WorldCylinder,
	type WorldSurface,
} from './exact-surface';

/**
 * Clearance (m) below which two surfaces are in contact. It exceeds D1's contact pad and
 * the skylight's 2 mm tap offset, so an admitted curved face buries no patch and crosses
 * no surface chart's tap plane.
 */
export const SURFACE_CLEARANCE = 3e-3;
/** Relative rounding (m per m of coordinate) within which a point lies on a cap's plane. */
const FLUSH = 1e-6;

export type ExactSurfaceRefusal =
	| 'backend'
	| 'transform'
	| 'tessellation'
	| 'material'
	| 'uncertain-coverage'
	| 'contact';

type Candidate = {
	readonly kind: AnalyticKind;
	/** The surface's own material, whatever a frame stage has bound over it. */
	readonly material: () => Material;
	readonly bind: (exact: SurfaceProxy | null) => void;
};
const candidates = new Map<Mesh, Candidate>();

/** Offer one authored solid for admission; returns the withdrawal. */
export function registerExactCandidate(mesh: Mesh, candidate: Candidate): () => void {
	candidates.set(mesh, candidate);
	return () => {
		if (candidates.get(mesh) === candidate) candidates.delete(mesh);
	};
}

const TEXTURES = [
	'map',
	'alphaMap',
	'aoMap',
	'bumpMap',
	'normalMap',
	'displacementMap',
	'roughnessMap',
	'metalnessMap',
	'emissiveMap',
	'lightMap',
] as const;
const NODES = [
	'colorNode',
	'opacityNode',
	'alphaTestNode',
	'normalNode',
	'roughnessNode',
	'metalnessNode',
	'emissiveNode',
	'positionNode',
	'geometryNode',
	'fragmentNode',
	'outputNode',
	'backdropNode',
] as const;

/** Whether a resolved material keeps every light path on the exact surface alone. */
export function exactMaterialQualifies(material: Material): boolean {
	const m = material as Material &
		Partial<MeshPhysicalMaterial> & {
			readonly userData: Record<string, unknown>;
			readonly [node: string]: unknown;
		};
	if (!m.visible || m.wireframe || m.flatShading || m.vertexColors || m.alphaTest > 0) return false;
	if (TEXTURES.some((slot) => m[slot])) return false;
	if (NODES.some((slot) => m[slot])) return false;
	const { userData } = m;
	if (userData.biskiqOpticalSolid) return userData.biskiqSolidRefusedFallback !== true;
	return (
		m.isMeshStandardMaterial === true &&
		m.metalness === 1 &&
		m.side === FrontSide &&
		!m.transparent &&
		m.opacity === 1 &&
		!((m.emissiveIntensity ?? 1) > 0 && m.emissive && m.emissive.getHex() !== 0) &&
		!(m.clearcoat! > 0) &&
		!(m.sheen! > 0) &&
		!(m.iridescence! > 0) &&
		!(m.transmission! > 0) &&
		!m.anisotropy &&
		userData.craftSurfaceProfile === undefined &&
		userData.craftSubstrate === undefined &&
		userData.solidWoodProfile === undefined &&
		userData.wetFilm === undefined
	);
}

/** What the contact answer depends on in one other mesh, compared by value per sync. */
type Obstacle = {
	geometry: BufferGeometry;
	version: number;
	world: Matrix4;
	instances: number;
	bounds: Box3;
	revision: number;
};
const obstacles = new WeakMap<Mesh, Obstacle>();
let revisions = 0;

/** Current world bounds, read from the vertices: a geometry's own box can be stale. */
function worldBounds(mesh: Mesh): Box3 {
	const position = mesh.geometry.getAttribute('position');
	if (!position || (mesh as Mesh & { isSkinnedMesh?: boolean }).isSkinnedMesh)
		return new Box3().setFromObject(mesh);
	const local = new Box3().setFromBufferAttribute(position as BufferAttribute);
	const instanced = mesh as InstancedMesh;
	if (!instanced.isInstancedMesh) return local.applyMatrix4(mesh.matrixWorld);
	const bounds = new Box3();
	const world = new Matrix4();
	for (let copy = 0; copy < instanced.count; copy++) {
		instanced.getMatrixAt(copy, world);
		bounds.union(local.clone().applyMatrix4(world.premultiply(mesh.matrixWorld)));
	}
	return bounds;
}

function obstacleOf(mesh: Mesh): Obstacle {
	const { geometry } = mesh;
	const position = geometry.getAttribute('position');
	const version =
		(position && 'version' in position ? position.version : 0) +
		(geometry.index?.version ?? 0) * 65_536 +
		(geometry.drawRange.count === Infinity ? 0 : geometry.drawRange.count + 1) * 2 ** 33;
	const instanced = mesh as InstancedMesh;
	const instances = instanced.isInstancedMesh
		? instanced.count * 65_536 + instanced.instanceMatrix.version
		: 0;
	const known = obstacles.get(mesh);
	if (
		known &&
		known.geometry === geometry &&
		known.version === version &&
		known.instances === instances &&
		known.world.equals(mesh.matrixWorld)
	)
		return known;
	const next = {
		geometry,
		version,
		instances,
		world: mesh.matrixWorld.clone(),
		bounds: worldBounds(mesh),
		revision: ++revisions,
	};
	obstacles.set(mesh, next);
	return next;
}

const flush = (surface: WorldSurface) =>
	FLUSH * Math.max(1, ...surface.centre.map((c) => Math.abs(c)));

/** Signed height above the cylinder's middle, and offsets across its axis. */
function cylinderFrame({ centre, axis }: WorldCylinder) {
	const seed: Vec3 = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
	const y = new Vector3(...axis);
	const x = new Vector3(...seed).addScaledVector(y, -y.dot(new Vector3(...seed))).normalize();
	const z = new Vector3().crossVectors(x, y);
	return (p: Vec3): Vec3 => {
		const d = new Vector3(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]);
		return [d.dot(x), d.dot(y), d.dot(z)];
	};
}

/**
 * Whether a convex polygon in a cylinder's own frame leaves it clear: wholly on or beyond
 * a cap's plane, or outside the cylinder grown by the clearance. The part level with the
 * grown solid is cut out first; what remains is measured across the axis.
 */
function polygonClears(points: readonly Vec3[], { radius, half }: WorldCylinder, on: number) {
	const heights = points.map((p) => p[1]);
	if (Math.min(...heights) >= half - on || Math.max(...heights) <= on - half) return true;
	const limit = half + SURFACE_CLEARANCE;
	let level: Vec3[] = [...points];
	for (const sign of [1, -1]) {
		const kept: Vec3[] = [];
		level.forEach((a, i) => {
			const b = level[(i + 1) % level.length]!;
			const [da, db] = [sign * a[1] - limit, sign * b[1] - limit];
			if (da <= 0) kept.push(a);
			if (da < 0 !== db < 0 && da !== db) {
				const t = da / (da - db);
				kept.push([a[0] + t * (b[0] - a[0]), sign * limit, a[2] + t * (b[2] - a[2])]);
			}
		});
		level = kept;
	}
	if (level.length === 0) return true;
	const flat = level.map((p): Vec3 => [p[0], 0, p[2]]);
	const reach = radius + SURFACE_CLEARANCE;
	if (flat.length < 3) return flat.every((p) => Math.hypot(p[0], p[2]) > reach);
	for (let i = 1; i + 1 < flat.length; i++)
		if (planarDistance(flat[0]!, flat[i]!, flat[i + 1]!) <= reach) return false;
	return true;
}

/** Distance from the axis to a triangle seen along it, which may be seen edge-on. */
function planarDistance(a: Vec3, b: Vec3, c: Vec3): number {
	const turn = (p: Vec3, q: Vec3) => p[0] * q[2] - p[2] * q[0];
	const [ab, bc, ca] = [turn(a, b), turn(b, c), turn(c, a)];
	const area = ab + bc + ca;
	if (area !== 0 && ab * area >= 0 && bc * area >= 0 && ca * area >= 0) return 0;
	const edge = (p: Vec3, q: Vec3) => {
		const [dx, dz] = [q[0] - p[0], q[2] - p[2]];
		const square = dx * dx + dz * dz;
		const t = square > 0 ? Math.min(1, Math.max(0, -(p[0] * dx + p[2] * dz) / square)) : 0;
		return Math.hypot(p[0] + t * dx, p[2] + t * dz);
	};
	return Math.min(edge(a, b), edge(b, c), edge(c, a));
}

const BOX_FACES = [
	[0, 1, 3, 2],
	[4, 5, 7, 6],
	[0, 1, 5, 4],
	[2, 3, 7, 6],
	[0, 2, 6, 4],
	[1, 3, 7, 5],
] as const;

/** Whether a whole box clears the cylinder; a box that contains it does not. */
function boxClears(box: Box3, cylinder: WorldCylinder): boolean {
	if (box.isEmpty()) return true;
	if (box.containsPoint(new Vector3(...cylinder.centre))) return false;
	const local = cylinderFrame(cylinder);
	const { min, max } = box;
	const corners = Array.from({ length: 8 }, (_, i) =>
		local([i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z]),
	);
	const on = flush(cylinder);
	const heights = corners.map((p) => p[1]);
	if (Math.min(...heights) >= cylinder.half - on || Math.max(...heights) <= on - cylinder.half)
		return true;
	return BOX_FACES.every((face) =>
		polygonClears(
			face.map((i) => corners[i]!),
			cylinder,
			0,
		),
	);
}

function clearOf(surface: WorldSurface, mesh: Mesh, uncertain: boolean): boolean {
	const extent =
		surface.kind === 'sphere' ? surface.radius : Math.hypot(surface.radius, surface.half);
	const reach = extent + SURFACE_CLEARANCE;
	const centre = new Vector3(...surface.centre);
	const { bounds } = obstacleOf(mesh);
	if (bounds.distanceToPoint(centre) > reach) return true;
	if (surface.kind === 'cylinder' && boxClears(bounds, surface)) return true;
	// A deforming or unqualified participant has bounds only; they must clear it.
	if (uncertain) return false;
	const local = surface.kind === 'cylinder' ? cylinderFrame(surface) : null;
	const on = flush(surface);
	const { geometry } = mesh;
	const position = geometry.getAttribute('position');
	const count = geometry.index?.count ?? position?.count ?? 0;
	const { start, count: drawn } = geometry.drawRange;
	const end = Math.min(count, start + drawn) - 2;
	const instanced = mesh as InstancedMesh;
	const world = new Matrix4();
	const v = new Vector3();
	const at = (i: number): Vec3 => {
		v.fromBufferAttribute(position!, geometry.index?.getX(i) ?? i).applyMatrix4(world);
		return [v.x, v.y, v.z];
	};
	for (let copy = 0; copy < (instanced.isInstancedMesh ? instanced.count : 1); copy++) {
		world.copy(mesh.matrixWorld);
		if (instanced.isInstancedMesh) {
			const placed = new Matrix4();
			instanced.getMatrixAt(copy, placed);
			world.multiply(placed);
		}
		for (let i = start; i < end; i += 3) {
			const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
			let apart = false;
			for (let k = 0; k < 3 && !apart; k++)
				apart =
					Math.min(a[k]!, b[k]!, c[k]!) - surface.centre[k]! > reach ||
					surface.centre[k]! - Math.max(a[k]!, b[k]!, c[k]!) > reach;
			if (apart) continue;
			if (surface.kind === 'cylinder') {
				if (!polygonClears([local!(a), local!(b), local!(c)], surface, on)) return false;
			} else if (pointTriangleDistance(surface.centre, a, b, c) <= reach) return false;
		}
	}
	return true;
}

/**
 * Whether two exact solids are clear of each other. A direction that parts them by the
 * clearance proves it; the directions tried settle every pair but some near a rim, which
 * stay triangles. Two flat caps may also meet, unless both are media: a shared interface
 * between two media has no single index step.
 */
function solidsClear(a: WorldSurface, b: WorldSurface, bothMedia: boolean): boolean {
	const between: Vec3 = [
		b.centre[0] - a.centre[0],
		b.centre[1] - a.centre[1],
		b.centre[2] - a.centre[2],
	];
	const dot = (u: Vec3, w: Vec3) => u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
	const gap = (n: Vec3) =>
		Math.abs(dot(between, n)) - surfaceSupport(a, n) - surfaceSupport(b, n);
	const directions: Vec3[] = [between];
	for (const solid of [a, b])
		if (solid.kind === 'cylinder') {
			const along = dot(between, solid.axis);
			directions.push(solid.axis, [
				between[0] - along * solid.axis[0],
				between[1] - along * solid.axis[1],
				between[2] - along * solid.axis[2],
			]);
		}
	for (const n of directions) {
		const length = Math.hypot(...n);
		if (!(length > 0)) continue;
		if (gap([n[0] / length, n[1] / length, n[2] / length]) > SURFACE_CLEARANCE) return true;
	}
	return (
		!bothMedia &&
		a.kind === 'cylinder' &&
		b.kind === 'cylinder' &&
		Math.abs(dot(a.axis, b.axis)) > 1 - 1e-12 &&
		gap(a.axis) >= -flush(a)
	);
}

type Participant = ReturnType<typeof participants>[number];

export type ExactSurfaceAdmission = {
	/**
	 * Decide every registered solid below `roots` and rebind the ones whose answer
	 * changed. Returns the meshes whose representation changed.
	 */
	sync(roots: readonly Object3D[]): readonly Mesh[];
	stats(): { readonly exact: number; readonly refused: ReadonlyMap<string, ExactSurfaceRefusal> };
};

/** `exact` is false on any backend other than WebGPU: every solid then stays triangles. */
export function createExactSurfaceAdmission(exact: () => boolean): ExactSurfaceAdmission {
	type Answer = { self: number; other: number; uncertain: boolean; clear: boolean };
	const answers = new WeakMap<Mesh, WeakMap<Mesh, Answer>>();
	let refused = new Map<string, ExactSurfaceRefusal>();
	let admitted = 0;

	function contactFree(
		mesh: Mesh,
		surface: WorldSurface,
		all: readonly Participant[],
		solids: ReadonlyMap<Mesh, WorldSurface>,
	): boolean {
		const own = answers.get(mesh) ?? new WeakMap<Mesh, Answer>();
		answers.set(mesh, own);
		const self = obstacleOf(mesh).revision;
		const medium = (of: Mesh) =>
			candidates.get(of)!.material().userData.biskiqOpticalSolid !== undefined;
		for (const other of all) {
			if (other.mesh === mesh) continue;
			const solid = solids.get(other.mesh);
			if (solid) {
				if (!solidsClear(surface, solid, medium(mesh) && medium(other.mesh))) return false;
				continue;
			}
			const { uncertain } = other;
			const { revision } = obstacleOf(other.mesh);
			let answer = own.get(other.mesh);
			if (answer?.self !== self || answer.other !== revision || answer.uncertain !== uncertain) {
				const clear = clearOf(surface, other.mesh, uncertain);
				answer = { self, other: revision, uncertain, clear };
				own.set(other.mesh, answer);
			}
			if (!answer.clear) return false;
		}
		return true;
	}

	function decide(
		entry: Participant,
		candidate: Candidate,
		all: readonly Participant[],
		solids: ReadonlyMap<Mesh, WorldSurface>,
	): SurfaceProxy | ExactSurfaceRefusal {
		if (!exact()) return 'backend';
		const { mesh } = entry;
		const surface = solids.get(mesh);
		if (!surface) return 'transform';
		const proxy = surfaceProxy(candidate.kind, mesh.geometry);
		if (proxy === null) return 'tessellation';
		const material = candidate.material();
		if (uncertainCoverage(material as SourceMaterial)) return 'uncertain-coverage';
		if (!exactMaterialQualifies(material)) return 'material';
		return contactFree(mesh, surface, all, solids) ? proxy : 'contact';
	}

	return {
		sync(roots) {
			if (candidates.size === 0 || (!exact() && admitted === 0)) return [];
			const all = participants(roots);
			const solids = new Map<Mesh, WorldSurface>();
			for (const { mesh } of all) {
				const candidate = candidates.get(mesh);
				// A mirrored transform reverses the proxy's winding; it stays triangles.
				if (!candidate || !(mesh.matrixWorld.determinant() > 0)) continue;
				const surface = worldSurface(candidate.kind, mesh.matrixWorld.elements);
				if (surface) solids.set(mesh, surface);
			}
			const changed: Mesh[] = [];
			refused = new Map();
			admitted = 0;
			for (const entry of all) {
				const candidate = candidates.get(entry.mesh);
				if (!candidate) continue;
				const answer = decide(entry, candidate, all, solids);
				const proxy = typeof answer === 'string' ? null : answer;
				if (typeof answer === 'string') refused.set(entry.mesh.name, answer);
				else admitted++;
				if (exactSurfaceOf(candidate.material()) === proxy) continue;
				candidate.bind(proxy);
				changed.push(entry.mesh);
			}
			return changed;
		},
		stats: () => ({ exact: admitted, refused }),
	};
}

/** The exact surface a participant draws, or null for triangles (single-material by construction). */
export function exactKindOf(source: readonly Material[]): AnalyticKind | null {
	return source.length === 1 ? (exactSurfaceOf(source[0]!)?.kind ?? null) : null;
}
