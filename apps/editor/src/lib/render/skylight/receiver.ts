import type { Node as Tsl } from 'three/webgpu';
import type { SkylightRole } from '../resources/material-descriptor';
import {
	DataTexture,
	FloatType,
	HalfFloatType,
	LinearFilter,
	MeshLambertMaterial,
	MeshStandardMaterial,
	type Material,
	RedFormat,
	RGFormat,
	RGBAFormat,
	Vector3,
	Vector4,
} from 'three';
import {
	attribute,
	Fn,
	If,
	Loop,
	dot,
	float,
	cameraViewMatrix,
	int,
	ivec2,
	mix,
	normalWorld,
	positionViewDirection,
	positionWorld,
	select,
	step,
	textureLoad,
	textureLevel,
	uniform,
	uniformTexture,
	vec2,
	vec3,
	vec4,
} from 'three/tsl';
import {
	LightingNode,
	MeshLambertNodeMaterial,
	MeshStandardNodeMaterial,
	StandardNodeLibrary,
} from 'three/webgpu';
import type { AtlasResult } from './atlas';
import { createCaptureVariant, HIT_FACING } from './bounce-material';
import type { SurfaceLight } from './surface-field';
import {
	createSurfaceReceiver,
	SURFACE_DISPLAY_BYTES,
	type SurfaceBank,
	type SurfacePublication,
} from './surface-receiver';
import {
	ATLAS_COLUMNS,
	atlasDimensions,
	DIRECTION_COUNT,
	FACE_SIZE,
	IRRADIANCE_SIZE,
	MOMENT_SIZE,
	MAX_SITES,
	type SiteGrid,
} from './sampling';

type Node = Tsl<'vec3'>;
type ScalarUniform = ReturnType<typeof uniform<'float'>>;

function octUv(d: Node) {
	const a = d.abs();
	const projected = d.div(a.x.add(a.y).add(a.z));
	const signs = step(0, projected.xy).mul(2).sub(1);
	const folded = projected.yx.abs().oneMinus().mul(signs);
	return select(projected.z.lessThan(0), folded, projected.xy).mul(0.5).add(0.5);
}

function cubeCoordinates(d: Node) {
	const a = d.abs();
	const x = a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z));
	const y = a.y.greaterThanEqual(a.z);
	const faceX = select(d.x.greaterThanEqual(0), 0, 1);
	const faceY = select(d.y.greaterThanEqual(0), 2, 3);
	const faceZ = select(d.z.greaterThanEqual(0), 4, 5);
	const u = select(
		x,
		d.z.mul(step(0, d.x).mul(2).sub(1)),
		select(y, d.x.negate(), d.x.mul(step(0, d.z).mul(-2).add(1))),
	);
	const v = select(x.or(y.not()), d.y, d.z.mul(step(0, d.y).mul(-2).add(1)));
	const major = a.x.max(a.y).max(a.z).max(1e-9);
	const xy = vec2(u, v).div(major).mul(0.5).add(0.5).mul(FACE_SIZE).sub(0.5);
	return { face: int(select(x, faceX, select(y, faceY, faceZ))), xy };
}

function readTile(
	node: ReturnType<typeof uniformTexture>,
	index: Tsl<'int'>,
	direction: Node,
	size: number,
	rows: ScalarUniform,
) {
	const stride = size + 2;
	const tile = vec2(index.mod(int(ATLAS_COLUMNS)), index.div(int(ATLAS_COLUMNS)));
	const uv = tile.mul(stride).add(octUv(direction).mul(size).add(1));
	return vec4(
		textureLevel(
			node,
			uv.div(vec2(ATLAS_COLUMNS, rows).mul(stride)),
			int(0),
		) as unknown as Tsl<'vec4'>,
	);
}

/** One fixed-size texture set per receiver. The renderer queues its texture
 * updates before the first draw that reads the new epoch. Texture bindings
 * therefore stay stable across both backends' bind-group caches. */
function makeTextures() {
	const [iw, ih] = atlasDimensions(MAX_SITES, IRRADIANCE_SIZE + 2);
	const [mw, mh] = atlasDimensions(MAX_SITES, MOMENT_SIZE + 2);
	const tile = () =>
		new DataTexture(new Uint16Array(4 * iw * ih), iw, ih, RGBAFormat, HalfFloatType);
	// LF5 direct sky is read only by LF6 captures; display carries LF6 once ready.
	const irradiance = tile();
	const display = tile();
	const moments = new DataTexture(new Uint16Array(2 * mw * mh), mw, mh, RGFormat, HalfFloatType);
	const depth = new DataTexture(
		new Float32Array(DIRECTION_COUNT * MAX_SITES),
		DIRECTION_COUNT,
		MAX_SITES,
		RedFormat,
		FloatType,
	);
	const meta = new DataTexture(
		new Float32Array(4 * MAX_SITES),
		MAX_SITES,
		1,
		RGBAFormat,
		FloatType,
	);
	for (const item of [irradiance, display, moments]) item.minFilter = item.magFilter = LinearFilter;
	return { irradiance, display, moments, depth, meta };
}

type ReceiverUniforms = ReturnType<typeof receiverUniforms>;

function receiverUniforms(zeroHalf: DataTexture, zeroFloat: DataTexture) {
	return {
		field: uniformTexture(zeroHalf),
		displayField: uniformTexture(zeroHalf),
		moments: uniformTexture(zeroHalf),
		depth: uniformTexture(zeroFloat),
		meta: uniformTexture(zeroFloat),
		origin: uniform(new Vector3()),
		dimensions: uniform(new Vector3(1, 1, 1)),
		spacing: uniform(1),
		rows: uniform(MAX_SITES / ATLAS_COLUMNS),
		far: uniform(1),
		decode: uniform(1),
		displayDecode: uniform(1),
		enabled: uniform(0),
		geographic: uniform(0),
		/** A lattice has been installed at least once; its extent stays known after a detach. */
		latticeKnown: uniform(0),
		/** Horizontal open-sky irradiance (lux) for eligible exterior ground. */
		openSky: uniform(new Vector3()),
		/** The World's occupied plan footprint: (minX, minZ, maxX, maxZ). Empty when min > max. */
		footprint: uniform(new Vector4(1, 1, -1, -1)),
	};
}

/**
 * Sky irradiance for **explicitly eligible exterior ground** (the World
 * environment's lit ground disc, nothing else).
 *
 * Inside the plan extent of an installed LF5 lattice the ground reads the
 * receiver exactly as any surface does, so enclosure, occlusion and LF6 bounce
 * apply and zero support stays zero. Open-sky irradiance applies only where
 * the ground is outside both that extent (the last installed one, even while
 * LF5 is detached) and the World's occupied footprint. An unresolved receiver,
 * zero interpolation support or a visibility rejection is never read as open sky:
 * inside a known lattice or footprint without a live receiver, the sky term is
 * zero. The value replaces, never adds to, the receiver read.
 */
function exteriorGroundRead(uniforms: ReceiverUniforms, read: () => Node) {
	const { origin, dimensions, spacing, enabled, latticeKnown, openSky, footprint } = uniforms;
	return Fn(() => {
		const point = positionWorld.toVar();
		const extent = origin.add(dimensions.sub(1).mul(spacing)).toVar();
		const inLattice = latticeKnown
			.greaterThan(0)
			.and(point.x.greaterThanEqual(origin.x))
			.and(point.x.lessThanEqual(extent.x))
			.and(point.z.greaterThanEqual(origin.z))
			.and(point.z.lessThanEqual(extent.z))
			.toVar();
		const inFootprint = point.x
			.greaterThanEqual(footprint.x)
			.and(point.x.lessThanEqual(footprint.z))
			.and(point.z.greaterThanEqual(footprint.y))
			.and(point.z.lessThanEqual(footprint.w))
			.toVar();
		const result = vec3(0).toVar();
		If(inLattice.and(enabled.greaterThan(0)), () => {
			result.assign(read());
		}).ElseIf(inLattice.not().and(inFootprint.not()), () => {
			result.assign(openSky);
		});
		return result;
	});
}

/** The sparse-or-chart irradiance read of one bank. LF6 captures read `direct`. */
function lightingRead(
	uniforms: ReceiverUniforms,
	surfaces: ReturnType<typeof createSurfaceReceiver>,
	bank: SurfaceBank,
) {
	const { field, displayField, moments, depth, meta, origin, dimensions, spacing, rows, far } =
		uniforms;
	const { decode, displayDecode, enabled } = uniforms;
	const irradiance = bank === 'direct' ? field : displayField;
	const scale = bank === 'direct' ? decode : displayDecode;
	return Fn((_inputs: unknown[], builder: Parameters<LightingNode['setup']>[0]) => {
		// Derivatives alone cannot establish the visible side on both framebuffer
		// conventions. View direction orients the actual triangle even when an
		// imported flat mesh has no vertex normals.
		// An LF6 hit point carries its arrival-side geometric normal instead.
		const point = builder.geometry.hasAttribute(HIT_FACING);
		const geometric = point
			? attribute(HIT_FACING, 'vec3').normalize().toVar()
			: (() => {
					const side = positionViewDirection.transformNormalByInverseViewMatrix(cameraViewMatrix);
					const triangle = positionWorld.dFdx().cross(positionWorld.dFdy()).normalize().toVar();
					return triangle.mul(select(dot(triangle, side).greaterThanEqual(0), 1, -1)).toVar();
				})();
		const material = builder.material as MeshLambertNodeMaterial | MeshStandardNodeMaterial;
		const flat = !point && (material.flatShading || !builder.geometry.hasAttribute('normal'));
		const shading = (flat && !material.normalMap ? geometric : normalWorld).toVar();
		const position = positionWorld.add(geometric.mul(0.002)).toVar();
		const summed = vec3(0).toVar();
		const total = float(0).toVar();
		const cached = vec4(0).toVar();
		If(enabled.greaterThan(0), () => {
			cached.assign(surfaces.read[bank](positionWorld, geometric, shading));
		});
		If(
			enabled
				.greaterThan(0)
				.and(cached.a.equal(0))
				.and(surfaces.needsLocal(geometric, builder).not()),
			() => {
				const lattice = position.sub(origin).div(spacing).toVar();
				const base = lattice.floor().toVar();
				const fraction = lattice.fract().toVar();
				Loop(8, ({ i }) => {
					const corner = vec3(i.mod(int(2)), i.div(int(2)).mod(int(2)), i.div(int(4)));
					const coordinate = base.add(corner).toVar();
					If(
						coordinate.greaterThanEqual(vec3(0)).all().and(coordinate.lessThan(dimensions).all()),
						() => {
							const index = int(
								coordinate.x.add(
									dimensions.x.mul(coordinate.y.add(dimensions.y.mul(coordinate.z))),
								),
							).toVar();
							const site = textureLoad(meta, ivec2(index, 0)).toVar();
							If(site.w.greaterThan(0), () => {
								const delta = position.sub(site.xyz).toVar();
								const length = delta.length().toVar();
								const segment = delta.div(length.max(1e-5)).toVar();
								const facing = dot(segment.negate(), geometric).max(0).toVar();
								If(facing.greaterThan(0), () => {
									const d = length.div(far).toVar();
									const cube = cubeCoordinates(segment);
									const lower = cube.xy.floor().clamp(0, FACE_SIZE - 1);
									const upper = cube.xy
										.floor()
										.add(1)
										.clamp(0, FACE_SIZE - 1);
									const faceBase = cube.face.mul(FACE_SIZE ** 2);
									const first = (x: Tsl<'float'>, y: Tsl<'float'>) =>
										textureLoad(
											depth,
											ivec2(faceBase.add(int(y).mul(FACE_SIZE)).add(int(x)), index),
										).r;
									const last = first(lower.x, lower.y)
										.max(first(upper.x, lower.y))
										.max(first(lower.x, upper.y))
										.max(first(upper.x, upper.y));
									// Only the resolved footprint can hard-reject. The bounded
									// receiver offset handles contact with the receiver's own face.
									If(d.lessThanEqual(last), () => {
										const moment = readTile(moments, index, segment, MOMENT_SIZE, rows).rg;
										const variance = moment.y.sub(moment.x.mul(moment.x)).max(0);
										const behind = d.sub(moment.x).max(0);
										const visibility = select(
											behind.greaterThan(0),
											variance.div(variance.add(behind.mul(behind)).max(1e-15)),
											1,
										);
										const factors = mix(fraction.oneMinus(), fraction, corner);
										const weight = factors.x.mul(factors.y, factors.z, facing, visibility);
										summed.addAssign(
											readTile(irradiance, index, shading, IRRADIANCE_SIZE, rows).rgb.mul(weight),
										);
										total.addAssign(weight);
									});
								});
							});
						},
					);
				});
			},
		);
		return select(cached.a.greaterThan(0), cached.rgb, summed.mul(scale).div(total.max(1e-20)));
	});
}

/**
 * Keep a receiving material's draws refreshed. three r187 refreshes a render
 * object's per-object uniforms and texture bindings only when its material
 * carries a node-valued property (or its lights or own properties change). The
 * receiver's read enters through `setupEnvironment`, which that check cannot
 * see, so a publication (`enabled`, decodes, lattice extent, banks) otherwise
 * reached a draw only when the Sun happened to move: with a still Sun (civil
 * dusk, a held instant) the lattice read stayed at its detached zero. Any
 * enumerable node property marks the material; this one is never read.
 */
function refreshEveryDraw(material: Material, node: Tsl): void {
	(material as unknown as { skylightReceiver?: Tsl }).skylightReceiver = node;
}

export function createSkylightReceiver() {
	const surfaces = createSurfaceReceiver();
	const zeroHalf = new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType);
	const zeroFloat = new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType);
	zeroHalf.needsUpdate = zeroFloat.needsUpdate = true;
	const uniforms = receiverUniforms(zeroHalf, zeroFloat);
	const { field, displayField, moments, depth, meta, origin, dimensions, spacing, far } = uniforms;
	const { decode, displayDecode, enabled, geographic, latticeKnown, openSky, footprint } = uniforms;

	const read = {
		direct: lightingRead(uniforms, surfaces, 'direct'),
		display: lightingRead(uniforms, surfaces, 'display'),
	};
	const exteriorGround = exteriorGroundRead(uniforms, () => read.display());

	let storage: ReturnType<typeof makeTextures> | null = null;
	const contentKeys = new WeakMap<Material, string>();
	const variants = new WeakMap<Material, Material | null>();
	const hitVariants = new WeakMap<Material, Material | null>();

	return {
		/** Keep a stable node across publication and source edits. `content` is
		 * the material's descriptor identity without per-scope bindings. */
		bind(material: MeshStandardNodeMaterial | MeshLambertNodeMaterial, content: string) {
			contentKeys.set(material, content);
			refreshEveryDraw(material, enabled);
			const setup = material.setupEnvironment;
			material.setupEnvironment = (builder) =>
				new SpatialEnvironmentNode(
					setup.call(material, builder),
					material instanceof MeshStandardNodeMaterial,
					read.display(),
					geographic,
				) as never;
			material.addEventListener('dispose', () => {
				variants.get(material)?.dispose();
				variants.delete(material);
				hitVariants.get(material)?.dispose();
				hitVariants.delete(material);
			});
		},
		/**
		 * Bind the World environment's lit ground as eligible exterior ground. It is
		 * never an LF5/LF6 participant (LF6 already reads the open ground as the
		 * product's analytic ground radiance), so it has no capture or hit variant
		 * and no content key: nothing it shows is captured back into the bounce.
		 */
		bindExteriorGround(material: MeshStandardNodeMaterial | MeshLambertNodeMaterial) {
			refreshEveryDraw(material, enabled);
			const setup = material.setupEnvironment;
			material.setupEnvironment = (builder) =>
				new SpatialEnvironmentNode(
					setup.call(material, builder),
					material instanceof MeshStandardNodeMaterial,
					exteriorGround(),
					geographic,
				) as never;
		},
		/**
		 * The resolved environment's open-sky horizontal irradiance (lux, before any
		 * view gain) and the World's occupied footprint. `null` clears the term.
		 */
		setExteriorGround(
			next: {
				readonly irradiance: readonly [number, number, number];
				readonly footprint: {
					readonly min: readonly [number, number, number];
					readonly max: readonly [number, number, number];
				} | null;
			} | null,
		) {
			if (next === null) {
				openSky.value.set(0, 0, 0);
				footprint.value.set(1, 1, -1, -1);
				return;
			}
			openSky.value.set(...next.irradiance);
			const area = next.footprint;
			if (area === null) footprint.value.set(1, 1, -1, -1);
			else footprint.value.set(area.min[0], area.min[2], area.max[0], area.max[2]);
		},
		/** The descriptor identity of a bound material, or `undefined`. */
		contentKey: (material: Material) => contentKeys.get(material),
		/** A view-independent diffuse twin that reads only LF5 direct sky. */
		captureVariant(material: Material): Material | null {
			if (!contentKeys.has(material)) return null;
			let variant = variants.get(material);
			if (variant === undefined) {
				variant = createCaptureVariant(
					material as MeshStandardNodeMaterial | MeshLambertNodeMaterial,
					(prior, physical) =>
						new SpatialEnvironmentNode(prior, physical, read.direct(), geographic, true),
				);
				if (variant !== null) refreshEveryDraw(variant, enabled);
				variants.set(material, variant);
			}
			return variant;
		},
		/** The capture lobe drawn at LF6 hit points (see bounce-hits). */
		hitVariant(material: Material): Material | null {
			if (!contentKeys.has(material)) return null;
			let variant = hitVariants.get(material);
			if (variant === undefined) {
				variant = createCaptureVariant(
					material as MeshStandardNodeMaterial | MeshLambertNodeMaterial,
					(prior, physical) =>
						new SpatialEnvironmentNode(prior, physical, read.direct(), geographic, true),
					true,
				);
				if (variant !== null) refreshEveryDraw(variant, enabled);
				hitVariants.set(material, variant);
			}
			return variant;
		},
		/** The surface-chart range a mesh's own draws read; LF6 hit points carry it. */
		surfaceRange: surfaces.rangeOf,
		setSurfaceCandidates: surfaces.setCandidates,
		setGeographic(active: boolean) {
			geographic.value = active ? 1 : 0;
		},
		install(grid: SiteGrid, atlas: AtlasResult, surface?: SurfacePublication) {
			surfaces.install(surface);
			if (storage === null) {
				storage = makeTextures();
				field.value = storage.irradiance;
				displayField.value = storage.display;
				moments.value = storage.moments;
				depth.value = storage.depth;
				meta.value = storage.meta;
			}
			for (const key of ['irradiance', 'display', 'moments', 'depth', 'meta'] as const) {
				const target = storage[key];
				const source =
					key === 'meta' ? atlas.sites : key === 'display' ? atlas.irradiance : atlas[key];
				(target.image.data as typeof source).set(source);
				target.needsUpdate = true;
			}
			origin.value.set(...grid.origin);
			dimensions.value.set(...grid.dimensions);
			spacing.value = grid.spacing;
			far.value = grid.far;
			decode.value = displayDecode.value = 2 ** -atlas.exponent;
			enabled.value = 1;
			latticeKnown.value = 1;
		},
		/** Publish LF6 for display: sky plus one diffuse bounce over the installed
		 * LF5 geometry. `null` restores the installed direct sky. */
		installDisplay(
			bounce: {
				irradiance: Uint16Array;
				exponent: number;
				surface?: SurfaceLight;
			} | null,
		) {
			if (storage === null) return;
			const source = bounce?.irradiance ?? (storage.irradiance.image.data as Uint16Array);
			(storage.display.image.data as Uint16Array).set(source);
			storage.display.needsUpdate = true;
			displayDecode.value = bounce === null ? decode.value : 2 ** -bounce.exponent;
			surfaces.installDisplay(bounce?.surface ?? null);
		},
		/** GPU bytes of the LF6 display banks (sparse tiles plus chart values). */
		displayBytes: () =>
			storage === null
				? 0
				: (storage.display.image.data as Uint16Array).byteLength + SURFACE_DISPLAY_BYTES,
		detach() {
			enabled.value = 0;
		},
		/** A confirmed empty World: no lattice, and no obsolete extent left to shadow the ground. */
		forget() {
			enabled.value = 0;
			latticeKnown.value = 0;
		},
		dispose() {
			surfaces.dispose();
			enabled.value = 0;
			if (storage !== null) {
				for (const item of Object.values(storage)) item.dispose();
				storage = null;
			}
			zeroHalf.dispose();
			zeroFloat.dispose();
		},
	};
}

class SpatialEnvironmentNode extends LightingNode {
	constructor(
		private readonly prior: LightingNode | null | undefined,
		private readonly physical: boolean,
		private readonly irradiance: Node,
		private readonly geographic: ScalarUniform,
		private readonly capture = false,
	) {
		super();
	}

	setup(builder: Parameters<LightingNode['setup']>[0]) {
		const context = builder.context as {
			iblIrradiance: Node;
			irradiance: Node;
		};
		if (this.capture) {
			// The capture lighting model reads only `irradiance`: LF5 direct sky, with
			// no analytic environment, LF3 reflection or prior LF6 publication.
			context.irradiance.addAssign(this.irradiance.mul(this.geographic));
			return null;
		}
		if (this.prior?.isLightingNode === true) this.prior.setup(builder);
		if (this.physical) {
			const target = context.iblIrradiance;
			target.assign(target.mul(this.geographic.oneMinus()).add(this.irradiance));
		} else {
			context.irradiance.addAssign(this.irradiance);
		}
		return null;
	}
}

const skylightLibrary = new StandardNodeLibrary();

/** How a surface receives the spatial skylight. */

export function bindSkylightMaterial(
	material: Material,
	binding?: ReturnType<typeof createSkylightReceiver>,
	content = '',
	role: SkylightRole = 'surface',
): Material {
	if (
		!binding ||
		!(
			material instanceof MeshStandardMaterial ||
			material instanceof MeshLambertMaterial ||
			material instanceof MeshStandardNodeMaterial ||
			material instanceof MeshLambertNodeMaterial
		)
	)
		return material;
	const receiver = skylightLibrary.fromMaterial(material);
	if (
		!(receiver instanceof MeshStandardNodeMaterial || receiver instanceof MeshLambertNodeMaterial)
	)
		return material;
	if (receiver !== material) material.dispose();
	if (role === 'exterior-ground') binding.bindExteriorGround(receiver);
	else binding.bind(receiver, content);
	return receiver;
}
