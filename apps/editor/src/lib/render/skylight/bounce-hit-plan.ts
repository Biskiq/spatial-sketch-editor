/**
 * LF6 hit planning and primitive reconstruction (see bounce-hits): every chart
 * hit is sorted by the material slot that shades it and rebuilt as a
 * world-space point on its retained triangle, with that mesh's interpolated
 * attributes. Pure CPU work, sliced by the caller.
 */
import {
	BackSide,
	DataUtils,
	DoubleSide,
	Matrix3,
	Vector3,
	Vector4,
	type BufferAttribute as Attribute,
	type InterleavedBufferAttribute,
	type Material,
	type Matrix4,
	type Mesh,
} from 'three';
import type { Vec3 } from '../atmosphere/types';
import { HIT_CHARTS, HIT_CLIP, HIT_FACING } from './bounce-material';
import { directions, dot, DIRECTION_COUNT } from './sampling';
import type { SurfaceVisibility } from './surface-field';
import { chartPosition } from './surface-layout';
import {
	HIT_BLACK,
	SOURCE_STRIDE,
	type SurfaceSources,
	type SurfaceTriangle,
} from './surface-meshes';

const WORDS = DIRECTION_COUNT / 32;
export const UNIT_WIDTH = 512;
export const UNIT_HEIGHT = 256;
/** Points per draw unit: one float RGBA texel each. */
export const UNIT = UNIT_WIDTH * UNIT_HEIGHT;
/** Half-float NaN: a hit left to the witness reconstruction. */
export const UNSHADED = 0x7e00;

/** Hit radiance as stored halves: `value × decode` is the radiance, and
 * `peak` is the largest radiance shaded, so the integrator's scale covers
 * hits no site captured. */
export type HitRadiance = {
	readonly values: Uint16Array;
	readonly decode: number;
	readonly peak: number;
};

/** The largest stored half: an octave under half's maximum (65,504). */
const STORED_LIMIT = 16_384;
const toHalf = DataUtils.toHalfFloat;
const fromHalf = DataUtils.fromHalfFloat;

/** Running power-of-two scale (stored = radiance × scale; 0 until a hit is
 * lit) and peak radiance of one bounce's hit shading. */
export type HitRange = { scale: number; peak: number };

/**
 * Store float radiance for `hits` (RGBA texels from `first` in `pixels`) as
 * halves. The scale only falls: before any value would pass `STORED_LIMIT`,
 * the scale drops to the power of two that holds the new peak and every half
 * already stored is rescaled by the same exact factor, so a bright surface no
 * site sees never saturates. A non-finite texel is left unshaded, for the
 * witness path. Returns how many hits that was.
 */
export function storeHitRadiance(
	radiance: Uint16Array,
	range: HitRange,
	hits: ArrayLike<number>,
	pixels: Float32Array,
	first: number,
): number {
	let max = 0;
	let invalid = 0;
	for (let i = 0; i < hits.length; i++) {
		for (let c = 0; c < 3; c++) {
			const value = pixels[4 * (first + i) + c]!;
			if (value > max && Number.isFinite(value)) max = value;
		}
	}
	if (max > range.peak) range.peak = max;
	if (range.peak * range.scale > STORED_LIMIT || (range.scale === 0 && range.peak > 0)) {
		const exponent = Math.max(-64, Math.min(64, Math.floor(Math.log2(STORED_LIMIT / range.peak))));
		const factor = range.scale === 0 ? 0 : 2 ** exponent / range.scale;
		range.scale = 2 ** exponent;
		if (factor !== 0)
			for (let k = 0; k < radiance.length; k++) {
				const stored = radiance[k]!;
				if (stored !== 0 && stored !== UNSHADED) radiance[k] = toHalf(fromHalf(stored) * factor);
			}
	}
	for (let i = 0; i < hits.length; i++) {
		const at = 3 * hits[i]!;
		const source = 4 * (first + i);
		if (
			!(
				Number.isFinite(pixels[source]!) &&
				Number.isFinite(pixels[source + 1]!) &&
				Number.isFinite(pixels[source + 2]!)
			)
		) {
			radiance.fill(UNSHADED, at, at + 3);
			invalid++;
			continue;
		}
		for (let c = 0; c < 3; c++)
			radiance[at + c] = toHalf(Math.max(0, pixels[source + c]!) * range.scale);
	}
	return invalid;
}

/** Vertex attributes a hit point carries when its mesh has them. */
const CARRIED = ['uv', 'uv1', 'uv2', 'uv3', 'color', 'tangent'] as const;
type Carried = (typeof CARRIED)[number];
type Source = Attribute | InterleavedBufferAttribute;

export type HitShadingInput = {
	readonly visibility: SurfaceVisibility;
	readonly sources: SurfaceSources;
	readonly triangles: readonly SurfaceTriangle[];
	/** The hit variant of a mesh's material slot, or `null` (captured black). */
	readonly variant: (mesh: Mesh, slot: number) => Material | null;
	/** The chart range a mesh's own draws read. */
	readonly range: (mesh: Mesh) => readonly [number, number, number];
};

/** One material's points in a unit: what the draw needs, in world space. */
type Batch = {
	readonly material: Material;
	readonly receiveShadow: boolean;
	readonly carried: readonly Carried[];
	readonly sizes: Partial<Record<Carried, number>>;
};

type Group = Batch & { readonly key: string };

type ShadingMesh = {
	readonly mesh: Mesh;
	readonly matrix: Matrix4;
	readonly normal: Matrix3;
	readonly attributes: Partial<Record<Carried | 'normal' | 'position', Source>>;
};

export type HitPlan = {
	/** Hits by group, contiguous; each entry is a hit index. */
	readonly order: Uint32Array;
	/** `[first, end)` of each group in `order`. */
	readonly spans: readonly (readonly [number, number])[];
	readonly groups: readonly Group[];
	/** Blocked direction of each hit, and the chart sample it belongs to. */
	readonly direction: Uint16Array;
	readonly sample: Uint32Array;
	readonly meshes: readonly ShadingMesh[];
	/** Result per hit (three halves): black and unshaded are prefilled. */
	readonly radiance: Uint16Array;
	readonly black: number;
	readonly unshaded: number;
};

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Whether the slot's display material renders the face a ray arrived at,
 * the same sidedness rule LF5 charts use (surface-meshes). */
function visibleFrom(mesh: Mesh, slot: number, back: boolean): boolean {
	const side = (Array.isArray(mesh.material) ? mesh.material[slot] : mesh.material)?.side;
	return side === DoubleSide || (back ? side === BackSide : side !== BackSide);
}

function carriedOf(mesh: Mesh, material: Material): Carried[] {
	const geometry = mesh.geometry;
	const carried = CARRIED.filter((name) => geometry.hasAttribute(name));
	const normalMapped = Boolean(
		(material as { normalMap?: unknown; clearcoatNormalMap?: unknown }).normalMap ||
			(material as { clearcoatNormalMap?: unknown }).clearcoatNormalMap,
	);
	// A point has no derivatives: a normal map needs an explicit tangent frame.
	if (normalMapped && !carried.includes('tangent')) carried.push('tangent');
	return carried;
}

/**
 * Sort every chart hit by the material that shades it. Pure apart from the
 * `variant` and `range` lookups; yields between slices.
 */
export async function planHits(
	input: HitShadingInput,
	signal: AbortSignal,
	yieldChunk: () => Promise<void> = yieldTask,
): Promise<HitPlan> {
	const { visibility, sources } = input;
	const total = visibility.hits.length;
	const radiance = new Uint16Array(3 * total);
	const direction = new Uint16Array(total);
	const sample = new Uint32Array(total);
	const groupOf = new Int32Array(total);
	const groups: Group[] = [];
	const byKey = new Map<string, number>();
	const meshes: ShadingMesh[] = sources.meshes.map(({ mesh, matrix }) => {
		const attributes: ShadingMesh['attributes'] = {};
		for (const name of ['position', 'normal', ...CARRIED] as const) {
			const attribute = mesh.geometry.getAttribute(name) as Source | undefined;
			if (attribute) attributes[name] = attribute;
		}
		return { mesh, matrix, normal: new Matrix3().getNormalMatrix(matrix), attributes };
	});
	// (shading mesh, slot) → group, resolved once each.
	const slotGroup = new Map<number, number>();
	let black = 0;
	let unshaded = 0;
	let hit = 0;
	for (const chart of visibility.charts) {
		if (chart.cuts === null) continue;
		const hemisphere = directions.flatMap(({ direction: d }, index) =>
			dot(chart.normal, d) > 0 ? [index] : [],
		);
		const end = chart.offset + chart.width * chart.height;
		for (let s = chart.offset; s < end; s++) {
			if ((s & 63) === 0) {
				await yieldChunk();
				signal.throwIfAborted();
			}
			for (const j of hemisphere) {
				if ((visibility.escaped[s * WORDS + (j >>> 5)]! >>> (j & 31)) & 1) continue;
				direction[hit] = j;
				sample[hit] = s;
				const triangle = visibility.primitives[hit]!;
				const meshIndex = sources.ids[SOURCE_STRIDE * triangle]!;
				let group = -1;
				if (meshIndex === HIT_BLACK) group = -2;
				else if (meshIndex >= 0) {
					const slot = sources.ids[SOURCE_STRIDE * triangle + 1]!;
					// An arrival at a face the material does not render reflects
					// nothing: for a one-sided surface it lies inside a solid.
					if (!visibleFrom(meshes[meshIndex]!.mesh, slot, visibility.hits[hit]! < 0)) group = -2;
				}
				if (group === -1 && meshIndex >= 0) {
					const slot = sources.ids[SOURCE_STRIDE * triangle + 1]!;
					const slotKey = meshIndex * 65536 + slot;
					const known = slotGroup.get(slotKey);
					if (known !== undefined) group = known;
					else {
						const { mesh } = meshes[meshIndex]!;
						const material = input.variant(mesh, slot);
						if (material === null) group = -2;
						else {
							const carried = carriedOf(mesh, material);
							const key = [material.uuid, mesh.receiveShadow, ...carried].join('|');
							group = byKey.get(key) ?? -1;
							if (group < 0) {
								group = groups.length;
								byKey.set(key, group);
								const sizes: Batch['sizes'] = {};
								for (const name of carried)
									sizes[name] =
										name === 'tangent' ? 4 : (mesh.geometry.getAttribute(name)?.itemSize ?? 4);
								groups.push({
									key,
									material,
									receiveShadow: mesh.receiveShadow,
									carried,
									sizes,
								});
							}
						}
						slotGroup.set(slotKey, group);
					}
				}
				groupOf[hit] = group;
				if (group === -2) black++;
				else if (group === -1) {
					unshaded++;
					radiance.fill(UNSHADED, 3 * hit, 3 * hit + 3);
				}
				hit++;
			}
		}
	}
	if (hit !== total) throw new Error('LF6 hit plan disagrees with the chart visibility');
	// Counting sort by group.
	const starts = new Uint32Array(groups.length + 1);
	for (let h = 0; h < total; h++) if (groupOf[h]! >= 0) starts[groupOf[h]! + 1]!++;
	for (let g = 0; g < groups.length; g++) starts[g + 1]! += starts[g]!;
	const spans = groups.map((_, g) => [starts[g]!, starts[g + 1]!] as const);
	const order = new Uint32Array(starts[groups.length]!);
	const cursor = starts.slice(0, groups.length);
	for (let h = 0; h < total; h++) {
		const g = groupOf[h]!;
		if (g >= 0) order[cursor[g]!++] = h;
	}
	return { order, spans, groups, direction, sample, meshes, radiance, black, unshaded };
}

const sampleCharts = new WeakMap<SurfaceVisibility, Uint16Array>();

/** Chart index of every sample. */
function chartOfSample(visibility: SurfaceVisibility): Uint16Array {
	let table = sampleCharts.get(visibility);
	if (table === undefined) {
		table = new Uint16Array(visibility.samples);
		for (const [index, chart] of visibility.charts.entries())
			table.fill(index, chart.offset, chart.offset + chart.width * chart.height);
		sampleCharts.set(visibility, table);
	}
	return table;
}

const scratch = { a: new Vector3(), b: new Vector3(), c: new Vector3(), v: new Vector4() };
const e1 = new Vector3();
const e2 = new Vector3();
const p = new Vector3();
const q = new Vector3();
const tv = new Vector3();

/**
 * Barycentric coordinates `(r, s, t)` of a ray's hit on a triangle (unclamped
 * plane intersection, then clamped onto the triangle).
 */
export function hitBarycentric(
	triangle: SurfaceTriangle,
	origin: Vec3,
	ray: Vec3,
	out: [number, number, number],
): void {
	const [a, b, c] = [triangle.a, triangle.b, triangle.c];
	e1.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
	e2.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
	p.set(ray[0], ray[1], ray[2]).cross(e2);
	const det = e1.dot(p);
	tv.set(origin[0] - a[0], origin[1] - a[1], origin[2] - a[2]);
	let s = 0;
	let t = 0;
	if (Math.abs(det) > 1e-14) {
		s = tv.dot(p) / det;
		q.copy(tv).cross(e1);
		t = (q.x * ray[0] + q.y * ray[1] + q.z * ray[2]) / det;
	}
	s = Math.min(1, Math.max(0, s));
	t = Math.min(1 - s, Math.max(0, t));
	out[0] = 1 - s - t;
	out[1] = s;
	out[2] = t;
}

function read(attribute: Source, id: number, size: number, target: number[], weight: number) {
	target[0]! += weight * attribute.getX(id);
	if (size > 1) target[1]! += weight * attribute.getY(id);
	if (size > 2) target[2]! += weight * attribute.getZ(id);
	if (size > 3) target[3]! += weight * attribute.getW(id);
}

/** Per-face tangent frame from positions and a UV channel (w = handedness). */
function faceTangent(mesh: ShadingMesh, ids: readonly number[], out: number[]): void {
	const position = mesh.attributes.position!;
	const uv = mesh.attributes.uv ?? mesh.attributes.uv1;
	out[0] = 1;
	out[1] = 0;
	out[2] = 0;
	out[3] = 1;
	if (!uv) return;
	const [i0, i1, i2] = ids as [number, number, number];
	const x1 = position.getX(i1) - position.getX(i0);
	const y1 = position.getY(i1) - position.getY(i0);
	const z1 = position.getZ(i1) - position.getZ(i0);
	const x2 = position.getX(i2) - position.getX(i0);
	const y2 = position.getY(i2) - position.getY(i0);
	const z2 = position.getZ(i2) - position.getZ(i0);
	const s1 = uv.getX(i1) - uv.getX(i0);
	const t1 = uv.getY(i1) - uv.getY(i0);
	const s2 = uv.getX(i2) - uv.getX(i0);
	const t2 = uv.getY(i2) - uv.getY(i0);
	const det = s1 * t2 - s2 * t1;
	if (Math.abs(det) < 1e-12) return;
	const r = 1 / det;
	const tx = (t2 * x1 - t1 * x2) * r;
	const ty = (t2 * y1 - t1 * y2) * r;
	const tz = (t2 * z1 - t1 * z2) * r;
	const bx = (s1 * x2 - s2 * x1) * r;
	const by = (s1 * y2 - s2 * y1) * r;
	const bz = (s1 * z2 - s2 * z1) * r;
	// Face normal in local space orients the handedness.
	const nx = y1 * z2 - z1 * y2;
	const ny = z1 * x2 - x1 * z2;
	const nz = x1 * y2 - y1 * x2;
	const length = Math.hypot(tx, ty, tz) || 1;
	out[0] = tx / length;
	out[1] = ty / length;
	out[2] = tz / length;
	const cx = ny * tz - nz * ty;
	const cy = nz * tx - nx * tz;
	const cz = nx * ty - ny * tx;
	out[3] = cx * bx + cy * by + cz * bz < 0 ? -1 : 1;
}

export type UnitArrays = {
	readonly batch: Batch;
	/** Texel of each point in the unit, and the hit it shades. */
	readonly first: number;
	readonly count: number;
	readonly arrays: Record<string, Float32Array>;
};

/**
 * Point attributes for hits `order[from, to)` of one group, written at unit
 * texels `texel…`. World-space position, normal, tangent and the arrival-side
 * geometric normal; carried vertex data interpolated as stored.
 */
export function assembleGroup(
	plan: HitPlan,
	input: HitShadingInput,
	group: number,
	from: number,
	to: number,
	texel: number,
	native: boolean,
): UnitArrays {
	const { visibility, sources, triangles } = input;
	const batch = plan.groups[group]!;
	const count = to - from;
	const arrays: Record<string, Float32Array> = {
		position: new Float32Array(3 * count),
		normal: new Float32Array(3 * count),
		[HIT_CLIP]: new Float32Array(2 * count),
		[HIT_FACING]: new Float32Array(3 * count),
		[HIT_CHARTS]: new Float32Array(3 * count),
	};
	for (const name of batch.carried) arrays[name] = new Float32Array(batch.sizes[name]! * count);
	const charts = chartOfSample(visibility);
	const weights: [number, number, number] = [0, 0, 0];
	const local = [0, 0, 0, 0];
	const ids = [0, 0, 0];
	const origin: [number, number, number] = [0, 0, 0];
	for (let k = 0; k < count; k++) {
		const h = plan.order[from + k]!;
		const triangle = visibility.primitives[h]!;
		const base = SOURCE_STRIDE * triangle;
		const mesh = plan.meshes[sources.ids[base]!]!;
		ids[0] = sources.ids[base + 2]!;
		ids[1] = sources.ids[base + 3]!;
		ids[2] = sources.ids[base + 4]!;
		const s = plan.sample[h]!;
		const chart = visibility.charts[charts[s]!]!;
		const within = s - chart.offset;
		const [ox, oy, oz] = chartPosition(
			chart,
			within % chart.width,
			Math.floor(within / chart.width),
		);
		origin[0] = ox;
		origin[1] = oy;
		origin[2] = oz;
		const ray = directions[plan.direction[h]!]!.direction;
		const surface = triangles[triangle]!;
		hitBarycentric(surface, origin, ray, weights);
		// Arrival-side geometric normal of the world triangle.
		const { a, b, c } = surface;
		const ux = b[0] - a[0];
		const uy = b[1] - a[1];
		const uz = b[2] - a[2];
		const vx = c[0] - a[0];
		const vy = c[1] - a[1];
		const vz = c[2] - a[2];
		let fx = uy * vz - uz * vy;
		let fy = uz * vx - ux * vz;
		let fz = ux * vy - uy * vx;
		const front = fx * ray[0] + fy * ray[1] + fz * ray[2] < 0;
		const fl = (front ? 1 : -1) / (Math.hypot(fx, fy, fz) || 1);
		fx *= fl;
		fy *= fl;
		fz *= fl;
		arrays[HIT_FACING]!.set([fx, fy, fz], 3 * k);
		// World position from the primitive (the hit point on the triangle).
		const px = weights[0] * a[0] + weights[1] * b[0] + weights[2] * c[0];
		const py = weights[0] * a[1] + weights[1] * b[1] + weights[2] * c[1];
		const pz = weights[0] * a[2] + weights[1] * b[2] + weights[2] * c[2];
		arrays.position!.set([px, py, pz], 3 * k);
		// Shading normal: interpolated vertex normal, flipped to the arrival side.
		const normal = mesh.attributes.normal;
		if (normal) {
			local.fill(0);
			for (let v = 0; v < 3; v++) read(normal, ids[v]!, 3, local, weights[v]!);
			const n = scratch.a
				.set(local[0]!, local[1]!, local[2]!)
				.applyMatrix3(mesh.normal)
				.normalize();
			const sign = front ? 1 : -1;
			arrays.normal!.set([sign * n.x, sign * n.y, sign * n.z], 3 * k);
		} else arrays.normal!.set([fx, fy, fz], 3 * k);
		for (const name of batch.carried) {
			const size = batch.sizes[name]!;
			const target = arrays[name]!;
			local.fill(0);
			const attribute = mesh.attributes[name];
			if (name === 'tangent' && !attribute) faceTangent(mesh, ids, local);
			else if (attribute)
				for (let v = 0; v < 3; v++) read(attribute, ids[v]!, size, local, weights[v]!);
			if (name === 'tangent') {
				const t = scratch.v.set(local[0]!, local[1]!, local[2]!, 0).applyMatrix4(mesh.matrix);
				const length = Math.hypot(t.x, t.y, t.z) || 1;
				// Mirrored frames and back-face arrivals flip the bitangent.
				const handed = (local[3]! < 0 ? -1 : 1) * (front ? 1 : -1);
				target.set([t.x / length, t.y / length, t.z / length, handed], 4 * k);
			} else for (let i = 0; i < size; i++) target[size * k + i] = local[i]!;
		}
		const range = input.range(mesh.mesh);
		arrays[HIT_CHARTS]!.set(range, 3 * k);
		const index = texel + k;
		const column = index % UNIT_WIDTH;
		const row = Math.floor(index / UNIT_WIDTH);
		// Readback rows run top-down natively and bottom-up on WebGL2.
		const y = native ? row : UNIT_HEIGHT - 1 - row;
		arrays[HIT_CLIP]!.set(
			[((column + 0.5) / UNIT_WIDTH) * 2 - 1, 1 - ((y + 0.5) / UNIT_HEIGHT) * 2],
			2 * k,
		);
	}
	return { batch, first: texel, count, arrays };
}
