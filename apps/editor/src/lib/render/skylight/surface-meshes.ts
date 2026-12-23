import {
	BackSide,
	Box3,
	DoubleSide,
	Matrix4,
	Vector3,
	type InstancedMesh,
	type Mesh,
	type Object3D,
} from 'three';
import type { Vec3 } from '../atmosphere/types';
import { surfaceReach, worldSurface, type WorldSurface } from '../optics/exact-surface';
import { exactKindOf } from '../optics/exact-surface-admission';
import { participants, type SourceMaterial } from './participants';
import { createCoverageReader, type Coverage } from './surface-coverage';

export const MAX_SURFACE_TRIANGLES = 32_768;
export const MAX_SURFACE_MESHES = 1_024;

type Samples<T> = readonly [T, T, T];
type UV = readonly [number, number];
export type SurfaceTriangle = {
	a: Vec3;
	b: Vec3;
	c: Vec3;
	coverage: Coverage | null;
	mapUv?: Samples<UV>;
	alphaUv?: Samples<UV>;
	vertexAlpha?: Samples<number>;
	/**
	 * V1's accepted exact surface in place of a triangle; `a`, `b` and `c` are then its
	 * box corners and centre, which bound and key it like any other primitive.
	 */
	exact?: WorldSurface;
};
export type ChartTriangle = {
	triangle: number;
	side: 1 | -1;
};
/** `key` is the occurrence's stable identity (I2 page keys); `index` is per snapshot. */
export type SurfaceMesh = { index: number; key?: string; charts: ChartTriangle[] };
export type SurfaceSnapshot = {
	triangles: SurfaceTriangle[];
	meshes: SurfaceMesh[];
	provisional: number;
};
/** What a surface triangle is, for LF6 hit shading. Main thread only. */
export type SurfaceSources = {
	/** Per triangle: shading mesh, material slot and three vertex ids, or
	 * `HIT_BLACK` (an uncertain participant's bounds, captured black) or
	 * `HIT_UNSHADED` (no reconstructable primitive) in the first slot. */
	readonly ids: Int32Array;
	/** Shading meshes by index, each with its world (and instance) matrix. */
	readonly meshes: readonly { mesh: Mesh; matrix: Matrix4 }[];
};
export const SOURCE_STRIDE = 5;
export const HIT_BLACK = -2;
export const HIT_UNSHADED = -1;
export type SurfaceGeometry = SurfaceSnapshot & {
	objects: Map<Object3D, number>;
	sources: SurfaceSources;
};

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function appendBounds(triangles: SurfaceTriangle[], box: Box3) {
	const lo = box.min;
	const hi = box.max;
	const v: Vec3[] = Array.from({ length: 8 }, (_, i) => [
		i & 1 ? hi.x : lo.x,
		i & 2 ? hi.y : lo.y,
		i & 4 ? hi.z : lo.z,
	]);
	for (const [a, b, c, d] of [
		[0, 2, 3, 1],
		[4, 5, 7, 6],
		[0, 4, 6, 2],
		[1, 3, 7, 5],
		[0, 1, 5, 4],
		[2, 6, 7, 3],
	]) {
		triangles.push(
			{ a: v[a!]!, b: v[b!]!, c: v[c!]!, coverage: null },
			{ a: v[a!]!, b: v[c!]!, c: v[d!]!, coverage: null },
		);
	}
}

export async function snapshotSurfaces(
	roots: readonly Object3D[],
	signal: AbortSignal,
): Promise<SurfaceGeometry | null> {
	const entries = participants(roots);
	if (entries.length > MAX_SURFACE_MESHES) return null;
	const triangles: SurfaceTriangle[] = [];
	const meshes: SurfaceMesh[] = [];
	const objects = new Map<Object3D, number>();
	const readCoverage = createCoverageReader();
	const coverings = new Map<SourceMaterial, ReturnType<typeof readCoverage>>();
	const matrix = new Matrix4();
	const point = new Vector3();
	let provisional = 0;
	const sourceIds: number[] = [];
	const shading: { mesh: Mesh; matrix: Matrix4 }[] = [];
	const mark = (from: number, kind: number) => {
		for (let t = from; t < triangles.length; t++) sourceIds.push(kind, 0, 0, 0, 0);
	};

	for (const { mesh, source, uncertain } of entries) {
		await yieldTask();
		signal.throwIfAborted();
		const instanced = mesh as InstancedMesh;
		const { geometry } = mesh;
		const position = geometry.getAttribute('position');
		const count = geometry.index?.count ?? position?.count ?? 0;
		const instances = instanced.isInstancedMesh ? instanced.count : 1;
		const meshTriangles = Math.ceil(count / 3) * instances;
		if (!position || meshTriangles === 0) continue;
		if (uncertain || meshTriangles + triangles.length > MAX_SURFACE_TRIANGLES) {
			const bounds = new Box3().setFromObject(mesh);
			const from = triangles.length;
			if (!bounds.isEmpty()) appendBounds(triangles, bounds.expandByScalar(0.002));
			mark(from, HIT_BLACK);
			provisional++;
			if (triangles.length > MAX_SURFACE_TRIANGLES) return null;
			continue;
		}
		const kind = exactKindOf(source);
		const exact = kind && worldSurface(kind, mesh.matrixWorld.elements);
		if (exact) {
			// It blocks exactly. Its diffuse reflectance is exactly zero, so it receives no
			// chart and each hit on it is black.
			const { centre } = exact;
			const reach = surfaceReach(exact);
			const at = (k: number) => centre.map((c, i) => c + k * reach[i]!) as unknown as Vec3;
			const from = triangles.length;
			triangles.push({ a: at(-1), b: at(1), c: centre, coverage: null, exact });
			mark(from, HIT_BLACK);
			continue;
		}
		const range = geometry.drawRange;
		const groups = Array.isArray(mesh.material)
			? geometry.groups
			: [{ start: 0, count, materialIndex: 0 }];
		const charts: ChartTriangle[] = [];
		// Instance colour lives outside the vertex attributes a hit point can
		// carry; those hits keep the site-witness reconstruction.
		const copies = Array.from({ length: instances }, (_, copy) => {
			const world = mesh.matrixWorld.clone();
			if (instanced.isInstancedMesh) {
				const instance = new Matrix4();
				instanced.getMatrixAt(copy, instance);
				world.multiply(instance);
			}
			const shadingIndex = instanced.instanceColor ? HIT_UNSHADED : shading.length;
			if (shadingIndex >= 0) shading.push({ mesh, matrix: world });
			return { world, shadingIndex };
		});
		for (const group of groups) {
			const material = source[group.materialIndex ?? 0];
			if (!material || !material.visible || material.isShadowMaterial) continue;
			const layers = coverings.get(material) ?? readCoverage(material);
			coverings.set(material, layers);
			let { coverage } = layers;
			const uv = (channel: number) => geometry.getAttribute(channel === 0 ? 'uv' : 'uv' + channel);
			const map = coverage?.map && uv(coverage.map.channel);
			const alpha = coverage?.alpha && uv(coverage.alpha.channel);
			if (layers.provisional || (coverage?.map && !map) || (coverage?.alpha && !alpha)) {
				provisional++;
				coverage = null;
			}
			const opaqueReceiver = !(material.alphaTest > 0) && !material.alphaTestNode;
			// Masked material remains an exact blocker. Its receiving domain needs
			// a chart clipped to the texture's covered components.
			if (!opaqueReceiver && !layers.provisional) provisional++;
			const color = coverage?.vertex ? geometry.getAttribute('color') : null;
			const first = Math.max(group.start, range.start);
			const end = Math.min(group.start + group.count, range.start + range.count, count) - 2;
			for (const { world, shadingIndex } of copies) {
				matrix.copy(world);
				const reverse = matrix.determinant() < 0;
				for (let i = first; i < end; i += 3) {
					if (triangles.length >= MAX_SURFACE_TRIANGLES) return null;
					if ((triangles.length & 511) === 0) {
						await yieldTask();
						signal.throwIfAborted();
					}
					const vertex = (step: number) => geometry.index?.getX(i + step) ?? i + step;
					const ids: Samples<number> = reverse
						? [vertex(0), vertex(2), vertex(1)]
						: [vertex(0), vertex(1), vertex(2)];
					const xyz = (id: number): Vec3 =>
						point.fromBufferAttribute(position, id).applyMatrix4(matrix).toArray();
					const uvAt = (attr: NonNullable<typeof map>, id: number): UV => [
						attr.getX(id),
						attr.getY(id),
					];
					const index = triangles.length;
					sourceIds.push(shadingIndex, group.materialIndex ?? 0, ids[0], ids[1], ids[2]);
					triangles.push({
						a: xyz(ids[0]),
						b: xyz(ids[1]),
						c: xyz(ids[2]),
						coverage,
						mapUv:
							coverage?.map && map
								? [uvAt(map, ids[0]), uvAt(map, ids[1]), uvAt(map, ids[2])]
								: undefined,
						alphaUv:
							coverage?.alpha && alpha
								? [uvAt(alpha, ids[0]), uvAt(alpha, ids[1]), uvAt(alpha, ids[2])]
								: undefined,
						vertexAlpha:
							color?.itemSize === 4
								? [color.getW(ids[0]), color.getW(ids[1]), color.getW(ids[2])]
								: undefined,
					});
					if (!instanced.isInstancedMesh && opaqueReceiver) {
						if (material.side !== BackSide) charts.push({ triangle: index, side: 1 });
						if (material.side === BackSide || material.side === DoubleSide)
							charts.push({ triangle: index, side: -1 });
					}
				}
			}
		}
		if (charts.length) {
			const index = meshes.length;
			meshes.push({ index, key: mesh.uuid, charts });
			objects.set(mesh, index);
		}
	}
	return {
		triangles,
		meshes,
		objects,
		provisional,
		sources: { ids: Int32Array.from(sourceIds), meshes: shading },
	};
}
