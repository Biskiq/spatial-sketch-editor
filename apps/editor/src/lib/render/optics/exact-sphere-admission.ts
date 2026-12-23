/**
 * V1's admission of analytic spheres: the one decision every consumer reads.
 *
 * An authored Scene sphere registers here with a way to rebind its material. `sync`
 * evaluates the accepted World and binds or unbinds the exact surface; the binding on
 * the drawn material (`exactSphereScale`) is then the single truth. V1's capture, the
 * skylight snapshots, the shadow pass and the raster all read it, so no two of them can
 * disagree, and an ineligible sphere is triangles for all of them.
 *
 * Eligible: a similarity transform; a closed inscribed tessellation; a qualified
 * optical-solid medium, or a uniform metal whose diffuse share is exactly zero, with no
 * coat, sheen, texture or procedural node; and clear space around it. A sphere that
 * another surface touches, enters or shares a boundary with needs contact clipping that
 * only the triangle path has. Moving any other object therefore re-decides it.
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
import { exactSphereScale, sphereProxyScale } from '../resources/exact-sphere-surface';
import { participants, uncertainCoverage, type SourceMaterial } from '../skylight/participants';
import { pointTriangleDistance, worldSphere, type WorldSphere } from './exact-sphere';

/**
 * Clearance (m) below which two surfaces are in contact. It exceeds D1's contact pad and
 * the skylight's 2 mm tap offset, so an admitted sphere buries no patch and crosses no
 * surface chart's tap plane.
 */
export const SPHERE_CLEARANCE = 3e-3;

export type ExactSphereRefusal =
	| 'backend'
	| 'transform'
	| 'tessellation'
	| 'material'
	| 'uncertain-coverage'
	| 'contact';

type Candidate = {
	/** The surface's own material, whatever a frame stage has bound over it. */
	readonly material: () => Material;
	readonly bind: (scale: number | null) => void;
};
const candidates = new Map<Mesh, Candidate>();

/** Offer one authored sphere for admission; returns the withdrawal. */
export function registerSphereCandidate(mesh: Mesh, candidate: Candidate): () => void {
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
export function sphereMaterialQualifies(material: Material): boolean {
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

function clearOf(sphere: WorldSphere, mesh: Mesh, uncertain: boolean): boolean {
	const reach = sphere.radius + SPHERE_CLEARANCE;
	const centre = new Vector3(...sphere.centre);
	if (obstacleOf(mesh).bounds.distanceToPoint(centre) > reach) return true;
	// A deforming or unqualified participant has bounds only; they must clear it.
	if (uncertain) return false;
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
			const local = new Matrix4();
			instanced.getMatrixAt(copy, local);
			world.multiply(local);
		}
		for (let i = start; i < end; i += 3) {
			const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
			let apart = false;
			for (let k = 0; k < 3 && !apart; k++)
				apart =
					Math.min(a[k]!, b[k]!, c[k]!) - sphere.centre[k]! > reach ||
					sphere.centre[k]! - Math.max(a[k]!, b[k]!, c[k]!) > reach;
			if (!apart && pointTriangleDistance(sphere.centre, a, b, c) <= reach) return false;
		}
	}
	return true;
}

type Participant = ReturnType<typeof participants>[number];

export type ExactSphereAdmission = {
	/**
	 * Decide every registered sphere below `roots` and rebind the ones whose answer
	 * changed. Returns the meshes whose representation changed.
	 */
	sync(roots: readonly Object3D[]): readonly Mesh[];
	stats(): { readonly exact: number; readonly refused: ReadonlyMap<string, ExactSphereRefusal> };
};

/** `exact` is false on any backend other than WebGPU: every sphere then stays triangles. */
export function createExactSphereAdmission(exact: () => boolean): ExactSphereAdmission {
	type Answer = { self: number; other: number; uncertain: boolean; clear: boolean };
	const answers = new WeakMap<Mesh, WeakMap<Mesh, Answer>>();
	let refused = new Map<string, ExactSphereRefusal>();
	let admitted = 0;

	function contactFree(
		mesh: Mesh,
		sphere: WorldSphere,
		all: readonly Participant[],
		spheres: ReadonlyMap<Mesh, WorldSphere>,
	): boolean {
		const own = answers.get(mesh) ?? new WeakMap<Mesh, Answer>();
		answers.set(mesh, own);
		const self = obstacleOf(mesh).revision;
		for (const other of all) {
			if (other.mesh === mesh) continue;
			const ball = spheres.get(other.mesh);
			if (ball) {
				const gap = Math.hypot(...sphere.centre.map((c, k) => c - ball.centre[k]!));
				if (gap <= sphere.radius + ball.radius + SPHERE_CLEARANCE) return false;
				continue;
			}
			const { uncertain } = other;
			const { revision } = obstacleOf(other.mesh);
			let answer = own.get(other.mesh);
			if (answer?.self !== self || answer.other !== revision || answer.uncertain !== uncertain) {
				const clear = clearOf(sphere, other.mesh, uncertain);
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
		spheres: ReadonlyMap<Mesh, WorldSphere>,
	): number | ExactSphereRefusal {
		if (!exact()) return 'backend';
		const { mesh } = entry;
		const sphere = spheres.get(mesh);
		if (!sphere) return 'transform';
		const scale = sphereProxyScale(mesh.geometry);
		if (scale === null) return 'tessellation';
		const material = candidate.material();
		if (uncertainCoverage(material as SourceMaterial)) return 'uncertain-coverage';
		if (!sphereMaterialQualifies(material)) return 'material';
		return contactFree(mesh, sphere, all, spheres) ? scale : 'contact';
	}

	return {
		sync(roots) {
			if (candidates.size === 0 || (!exact() && admitted === 0)) return [];
			const all = participants(roots);
			const spheres = new Map<Mesh, WorldSphere>();
			for (const { mesh } of all) {
				if (!candidates.has(mesh)) continue;
				// A mirrored transform reverses the proxy's winding; it stays triangles.
				const sphere =
					mesh.matrixWorld.determinant() > 0 ? worldSphere(mesh.matrixWorld.elements) : null;
				if (sphere) spheres.set(mesh, sphere);
			}
			const changed: Mesh[] = [];
			refused = new Map();
			admitted = 0;
			for (const entry of all) {
				const candidate = candidates.get(entry.mesh);
				if (!candidate) continue;
				const answer = decide(entry, candidate, all, spheres);
				const scale = typeof answer === 'number' ? answer : null;
				if (scale === null) refused.set(entry.mesh.name, answer as ExactSphereRefusal);
				else admitted++;
				if (exactSphereScale(candidate.material()) === scale) continue;
				candidate.bind(scale);
				changed.push(entry.mesh);
			}
			return changed;
		},
		stats: () => ({ exact: admitted, refused }),
	};
}

/** Whether a participant's drawn surface is the exact sphere (single-material by construction). */
export function isExactSphere(source: readonly Material[]): boolean {
	return source.length === 1 && exactSphereScale(source[0]!) !== null;
}
