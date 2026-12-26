/**
 * E1 aerial perspective on the GPU: `L_view = T(0,d)·L_surface + S(0,d)`.
 *
 * One camera-independent `AerialTable` (from the World's geographic product)
 * is realized as a half-float 3D texture and read by two nodes:
 *
 * - the scene fog node, run by every NodeMaterial with `fog` on: the segment
 *   from the rendering camera to the shaded fragment. A reflection or skylight
 *   capture renders with its own camera, so a secondary view uses its own
 *   segment. Orthographic views have no viewer distance and pass unchanged.
 * - the background node: above the camera's geometric horizon the disc-free
 *   field (already the whole atmosphere, so never fogged again); below it the
 *   Earth-intersected ground at the camera's own height, `T·L_g + S`.
 *
 * Texture layout (every axis ≤ 256, the WebGL2 3D-texture floor):
 * x = tile·D + distance slice, y = elevation row,
 * z = level·(N + 2) + azimuth column, with one wrap column each side of every
 * level's block. Trilinear filtering stays inside one tile and level because
 * lookups never leave the texel centres of their block. Tiles 1–5 are stored
 * × 2^storageExponent.
 *
 * The camera's height above the site ground selects two levels and blends them
 * as the CPU sample does (`aerialTileGeometric`, `aerialLevelBlend`); the
 * phases are applied per fragment (ν is constant along the segment).
 */

import {
	ClampToEdgeWrapping,
	Data3DTexture,
	DataUtils,
	HalfFloatType,
	LinearFilter,
	RGBAFormat,
	type Texture,
} from 'three';
import {
	abs,
	asin,
	atan,
	cameraPosition,
	cameraProjectionMatrix,
	clamp,
	equirectUV,
	exp,
	float,
	floor,
	Fn,
	log,
	max,
	min,
	mix,
	normalWorldGeometry,
	output,
	positionWorld,
	select,
	sign,
	sqrt,
	step,
	texture,
	texture3D,
	uniform,
	vec3,
	vec4,
} from 'three/tsl';
import type { Node } from 'three/webgpu';
import { AERIAL_TILES, type AerialTable } from './atmosphere';
import { AERIAL_GEOMETRIC_FLOOR, aerialTileGeometric } from './atmosphere/spectral/aerial';
import { SEA_LEVEL_RADIUS_METERS } from './atmosphere/spectral/medium';

type Shape = {
	readonly levels: readonly number[];
	readonly elevationCount: number;
	readonly azimuthCount: number;
	readonly distanceCount: number;
	readonly maxDistanceMeters: number;
	readonly distanceScaleMeters: number;
};

function shapeKey(shape: Shape): string {
	return JSON.stringify([
		shape.levels,
		shape.elevationCount,
		shape.azimuthCount,
		shape.distanceCount,
		shape.maxDistanceMeters,
		shape.distanceScaleMeters,
	]);
}

/** Texture axis floor shared by WebGPU and WebGL2 3D textures. */
export const AERIAL_TEXTURE_AXIS_LIMIT = 256;

function aerialExtent(table: AerialTable) {
	const L = table.levels.length;
	const N = table.azimuthCount;
	const width = AERIAL_TILES * table.distanceCount;
	const height = table.elevationCount;
	const depth = L * (N + 2);
	if (Math.max(width, height, depth) > AERIAL_TEXTURE_AXIS_LIMIT) {
		throw new Error(
			`aerial texture ${width}×${height}×${depth} exceeds ${AERIAL_TEXTURE_AXIS_LIMIT}`,
		);
	}
	return { width, height, depth };
}

/** Write the table's tiles as half-float texels. */
function writeAerialTexels(table: AerialTable, storageExponent: number, out: Uint16Array): void {
	const L = table.levels.length;
	const E = table.elevationCount;
	const N = table.azimuthCount;
	const D = table.distanceCount;
	const { width, height } = aerialExtent(table);
	const scale = 2 ** storageExponent;
	const cell = AERIAL_TILES * 3;
	for (let level = 0; level < L; level += 1) {
		for (let column = 0; column < N + 2; column += 1) {
			const a = (column - 1 + N) % N;
			const j = level * (N + 2) + column;
			for (let e = 0; e < E; e += 1) {
				for (let k = 0; k < D; k += 1) {
					const source = (((level * E + e) * N + a) * D + k) * cell;
					for (let tile = 0; tile < AERIAL_TILES; tile += 1) {
						const x = tile * D + k;
						const target = ((j * height + e) * width + x) * 4;
						const s = tile === 0 ? 1 : scale;
						for (let c = 0; c < 3; c += 1) {
							out[target + c] = DataUtils.toHalfFloat(table.data[source + tile * 3 + c]! * s);
						}
						out[target + 3] = DataUtils.toHalfFloat(1);
					}
				}
			}
		}
	}
}

/** Realize the table's tiles as the node's 3D texture. */
export function aerialTexture(table: AerialTable, storageExponent: number): Data3DTexture {
	const { width, height, depth } = aerialExtent(table);
	const out = new Uint16Array(width * height * depth * 4);
	writeAerialTexels(table, storageExponent, out);
	const result = new Data3DTexture(out, width, height, depth);
	result.format = RGBAFormat;
	result.type = HalfFloatType;
	result.magFilter = LinearFilter;
	result.minFilter = LinearFilter;
	result.wrapS = ClampToEdgeWrapping;
	result.wrapT = ClampToEdgeWrapping;
	result.wrapR = ClampToEdgeWrapping;
	result.generateMipmaps = false;
	result.unpackAlignment = 1;
	result.needsUpdate = true;
	return result;
}

const PI = Math.PI;

/**
 * Height blend of one tile between two levels, as `aerialLevelBlend`:
 * geometric, linear where the tile vanishes at one level.
 */
function levelBlend(a: Node<'vec3'>, b: Node<'vec3'>, t: Node<'float'>): Node<'vec3'> {
	const linear = mix(a, b, t);
	const geometric = exp(mix(log(max(a, 1e-30)), log(max(b, 1e-30)), t));
	const both = step(max(a, b).mul(AERIAL_GEOMETRIC_FLOOR), min(a, b)).mul(step(1e-30, min(a, b)));
	return mix(linear, geometric, both);
}

const rayleighPhase = (nu: Node<'float'>) =>
	nu
		.mul(nu)
		.add(1)
		.mul(3 / (16 * PI));

function hgPhase(nu: Node<'float'>, g: Node<'float'>): Node<'float'> {
	const denominator = g.mul(g).add(1).sub(g.mul(nu).mul(2));
	return g
		.mul(g)
		.oneMinus()
		.div(denominator.mul(sqrt(denominator)).mul(4 * PI));
}

/** Lower table level index and blend for a camera height (constant per draw). */
function levelOf(levels: readonly number[], h: Node<'float'>) {
	const L = levels.length;
	let index: Node<'float'> = float(0);
	for (let i = 1; i < L - 1; i += 1) index = select(h.greaterThan(levels[i]!), float(i), index);
	let lo: Node<'float'> = float(levels[0]!);
	let hi: Node<'float'> = float(levels[Math.min(1, L - 1)]!);
	for (let i = 1; i < L - 1; i += 1) {
		lo = select(index.equal(i), float(levels[i]!), lo);
		hi = select(index.equal(i), float(levels[i + 1]!), hi);
	}
	const t = clamp(h.sub(lo).div(max(hi.sub(lo), 1e-3)), 0, 1);
	return { index, t };
}

type AerialRead = (dir: Node<'vec3'>, d: Node<'float'>, h: Node<'float'>) => Node<'vec3'>;
function shadedSegment(
	h: Node<'float'>,
	isOrtho: Node<'bool'>,
	bank: AerialPerspectiveState['bank'],
	segmentTransmittance: AerialRead,
	segmentInScatter: AerialRead,
) {
	const offset = positionWorld.sub(cameraPosition);
	const d = offset.length();
	const dir = offset.div(max(d, 1e-6));

	const T = select(isOrtho, vec3(1), segmentTransmittance(dir, d, h));
	const S = select(isOrtho, vec3(0), segmentInScatter(dir, d, h));
	const L = output.rgb.mul(T).add(S);
	const media = bank?.apply(
		dir,
		d,
		L,
		(r) => segmentTransmittance(dir, r, h),
		(r) => segmentInScatter(dir, r, h),
	);
	return vec4(media ? select(isOrtho, L, media) : L, output.a);
}
export type AerialPerspectiveState = {
	bank?: ReturnType<typeof import('./weather/playback').fogView>;
	readonly table: AerialTable;
	readonly storageExponent: number;
	/** Open ground's outgoing radiance, cd/m² (the background's lower hemisphere). */
	readonly groundRadiance: readonly [number, number, number];
	/** Site ground elevation above sea level, metres. */
	readonly siteElevationMeters: number;
};

/**
 * The World's aerial-perspective nodes. `update` rewrites the table and uniforms in
 * place, because Three refreshes no static object for a changed fog texture: a
 * swapped texture would leave those objects bound to the old one. A table of another shape (coarse ↔ full) rebuilds the node graph, so
 * the caller reinstalls `fogNode` and `backgroundNode` when `rebuilt` is true.
 */
export function createAerialPerspective(initial: AerialPerspectiveState) {
	const sunDirection = uniform(vec3(0, 1, 0));
	const moonDirection = uniform(vec3(0, -1, 0));
	const azimuthOrigin = uniform(0);
	const asymmetry = uniform(0.8);
	const decode = uniform(1);
	const groundY = uniform(0);
	const groundRadius = uniform(SEA_LEVEL_RADIUS_METERS);
	const groundRadiance = uniform(vec3(0, 0, 0));
	const fieldDecode = uniform(1);
	let current: Data3DTexture = aerialTexture(initial.table, initial.storageExponent);
	// The table a rebuilt graph replaced. A node graph or bind group recorded before
	// the rebuild (a capture in flight) may still reference it until its next frame,
	// so it is released one rebuild later.
	let retired: Data3DTexture | null = null;
	let shape = shapeKey(initial.table);
	/** The uploaded table's identity: an unchanged table (an exposure edit) reuses its texture. */
	let uploaded = `${initial.table.key}|${initial.storageExponent}`;
	let field: Texture | null = null;
	let bank = initial.bank;
	let nodes = build(initial.table);
	apply(initial);

	function apply(state: AerialPerspectiveState): void {
		sunDirection.value.set(...state.table.sunDirection);
		moonDirection.value.set(...state.table.moonDirection);
		azimuthOrigin.value = state.table.azimuthOrigin;
		asymmetry.value = state.table.aerosolAsymmetry;
		decode.value = 2 ** -state.storageExponent;
		groundRadius.value = SEA_LEVEL_RADIUS_METERS + state.siteElevationMeters;
		groundRadiance.value.set(...state.groundRadiance);
	}

	function build(table: Shape) {
		const L = table.levels.length;
		const E = table.elevationCount;
		const N = table.azimuthCount;
		const D = table.distanceCount;
		const tableNode = texture3D(current);
		const levels = table.levels;
		const logRange = Math.log1p(table.maxDistanceMeters / table.distanceScaleMeters);

		const cameraHeight = () => max(cameraPosition.y.sub(groundY), 0);
		// Three's own orthographic test (Background.js): projection[3][3] is 1.
		const projection = cameraProjectionMatrix as unknown as {
			element(i: number): { element(j: number): Node<'float'> };
		};
		const isOrtho = projection.element(3).element(3).equal(1);

		const segmentTransmittance = (dir: Node<'vec3'>, d: Node<'float'>, h: Node<'float'>) =>
			aerialTerm(dir, d, h, 'T');
		const segmentInScatter = (dir: Node<'vec3'>, d: Node<'float'>, h: Node<'float'>) =>
			aerialTerm(dir, d, h, 'S');

		function aerialTerm(
			dir: Node<'vec3'>,
			d: Node<'float'>,
			h: Node<'float'>,
			which: 'T' | 'S',
		): Node<'vec3'> {
			const e = clamp(asin(clamp(dir.y, -1, 1)).div(PI / 2), -1, 1);
			const row = sign(e)
				.mul(sqrt(abs(e)))
				.add(1)
				.mul(0.5);
			const fe = clamp(row.mul(E).sub(0.5), 0, E - 1);
			// Column a is centred on azimuthOrigin + a·2π/N; texture column a + 1.
			const relative = atan(dir.x, dir.z.negate()).sub(azimuthOrigin);
			const az = relative.sub(floor(relative.div(2 * PI)).mul(2 * PI));
			const fa = az
				.div(2 * PI)
				.mul(N)
				.add(1);
			const fd = clamp(log(d.div(table.distanceScaleMeters).add(1)).div(logRange), 0, 1).mul(D - 1);
			const y = fe.add(0.5).div(E);
			const { index, t } = levelOf(levels, h);
			const upper = index.add(1).min(L - 1);
			const fetch = (tile: number, level: Node<'float'>) =>
				tableNode.sample(
					vec3(
						fd.add(tile * D + 0.5).div(AERIAL_TILES * D),
						y,
						level
							.mul(N + 2)
							.add(fa)
							.add(0.5)
							.div(L * (N + 2)),
					),
				).rgb;
			const blend = (tile: number) => {
				const a = fetch(tile, index);
				const b = fetch(tile, upper);
				return aerialTileGeometric(tile) ? levelBlend(a, b, t) : mix(a, b, t);
			};
			if (which === 'T') return blend(0);
			const nuSun = dir.dot(sunDirection);
			const nuMoon = dir.dot(moonDirection);
			return blend(1)
				.mul(rayleighPhase(nuSun))
				.add(blend(2).mul(hgPhase(nuSun, asymmetry)))
				.add(blend(3).mul(rayleighPhase(nuMoon)))
				.add(blend(4).mul(hgPhase(nuMoon, asymmetry)))
				.add(blend(5))
				.mul(decode);
		}

		const fogNode = Fn(() => {
			return shadedSegment(cameraHeight(), isOrtho, bank, segmentTransmittance, segmentInScatter);
		})();

		const fieldNode = texture(field ?? current);
		const backgroundNode = Fn(() => {
			const dir = normalWorldGeometry.normalize();
			const h = cameraHeight();
			const r = groundRadius.add(h);
			const c = h.mul(groundRadius.mul(2).add(h));
			const rmu = r.mul(dir.y);
			const disc = rmu.mul(rmu).sub(c);
			const hit = dir.y.lessThan(0).and(disc.greaterThanEqual(0));
			const d = c.div(max(rmu.negate().add(sqrt(max(disc, 0))), 1e-6));
			const ground = groundRadiance
				.mul(segmentTransmittance(dir, d, h))
				.add(segmentInScatter(dir, d, h));
			const skyDir = vec3(dir.x, max(dir.y, 1e-4), dir.z).normalize();
			const sky = fieldNode.sample(equirectUV(skyDir)).rgb.mul(fieldDecode);
			const L = select(hit, ground, sky);
			return vec4(
				bank?.apply(
					dir,
					select(hit, d, float(1e5)),
					L,
					(r) => segmentTransmittance(dir, r, h),
					(r) => segmentInScatter(dir, r, h),
				) ?? L,
				1,
			);
		})();

		return { fogNode, backgroundNode, fieldNode };
	}

	return {
		get fogNode(): Node {
			return nodes.fogNode;
		},
		get backgroundNode(): Node {
			return nodes.backgroundNode;
		},
		/** The World's equirectangular field texture and its storage decode. */
		setField(next: Texture, storageExponent: number): void {
			field = next;
			nodes.fieldNode.value = next;
			fieldDecode.value = 2 ** -storageExponent;
		},
		/** World datum: the site ground's World Y. */
		setGroundY(value: number): void {
			groundY.value = value;
		},
		update(state: AerialPerspectiveState): {
			readonly rebuilt: boolean;
			readonly uploaded: boolean;
		} {
			const identity = `${state.table.key}|${state.storageExponent}`;
			const changed = bank !== state.bank;
			bank = state.bank;
			if (identity === uploaded) {
				if (changed) nodes = build(state.table);
				apply(state);
				return { rebuilt: changed, uploaded: false };
			}
			uploaded = identity;
			const nextShape = shapeKey(state.table);
			const reshaped = nextShape !== shape;
			if (reshaped) {
				shape = nextShape;
				retired?.dispose();
				retired = current;
				current = aerialTexture(state.table, state.storageExponent);
			} else {
				writeAerialTexels(state.table, state.storageExponent, current.image.data as Uint16Array);
				current.needsUpdate = true;
			}
			const rebuilt = changed || reshaped;
			if (rebuilt) nodes = build(state.table);
			apply(state);
			return { rebuilt, uploaded: true };
		},
		dispose(): void {
			retired?.dispose();
			retired = null;
			current.dispose();
		},
	};
}
