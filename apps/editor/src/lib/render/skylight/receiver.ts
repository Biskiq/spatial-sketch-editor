import type { Node as Tsl } from 'three/webgpu';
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
} from 'three';
import {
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
import { createSurfaceReceiver, type SurfacePublication } from './surface-receiver';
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
	const irradiance = new DataTexture(
		new Uint16Array(4 * iw * ih),
		iw,
		ih,
		RGBAFormat,
		HalfFloatType,
	);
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
	for (const item of [irradiance, moments]) item.minFilter = item.magFilter = LinearFilter;
	return { irradiance, moments, depth, meta };
}

export function createSkylightReceiver() {
	const surfaces = createSurfaceReceiver();
	const zeroHalf = new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType);
	const zeroFloat = new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType);
	zeroHalf.needsUpdate = zeroFloat.needsUpdate = true;
	const field = uniformTexture(zeroHalf);
	const moments = uniformTexture(zeroHalf);
	const depth = uniformTexture(zeroFloat);
	const meta = uniformTexture(zeroFloat);
	const origin = uniform(new Vector3());
	const dimensions = uniform(new Vector3(1, 1, 1));
	const spacing = uniform(1);
	const rows = uniform(MAX_SITES / ATLAS_COLUMNS);
	const far = uniform(1);
	const decode = uniform(1);
	const enabled = uniform(0);
	const geographic = uniform(0);

	const read = Fn((_inputs: unknown[], builder: Parameters<LightingNode['setup']>[0]) => {
		// Derivatives alone cannot establish the visible side on both framebuffer
		// conventions. View direction orients the actual triangle even when an
		// imported flat mesh has no vertex normals.
		const side = positionViewDirection.transformNormalByInverseViewMatrix(cameraViewMatrix);
		const triangle = positionWorld.dFdx().cross(positionWorld.dFdy()).normalize().toVar();
		const geometric = triangle.mul(select(dot(triangle, side).greaterThanEqual(0), 1, -1)).toVar();
		const material = builder.material as MeshLambertNodeMaterial | MeshStandardNodeMaterial;
		const flat = material.flatShading || !builder.geometry.hasAttribute('normal');
		const shading = (flat && !material.normalMap ? geometric : normalWorld).toVar();
		const position = positionWorld.add(geometric.mul(0.002)).toVar();
		const summed = vec3(0).toVar();
		const total = float(0).toVar();
		const cached = vec4(0).toVar();
		If(enabled.greaterThan(0), () => {
			cached.assign(surfaces.read(positionWorld, geometric, shading));
		});
		If(
			enabled.greaterThan(0).and(cached.a.equal(0)).and(surfaces.needsLocal(geometric).not()),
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
											readTile(field, index, shading, IRRADIANCE_SIZE, rows).rgb.mul(weight),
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
		return select(cached.a.greaterThan(0), cached.rgb, summed.mul(decode).div(total.max(1e-20)));
	});

	let storage: ReturnType<typeof makeTextures> | null = null;

	return {
		/** Keep a stable node across publication and source edits. */
		bind(material: MeshStandardNodeMaterial | MeshLambertNodeMaterial) {
			const setup = material.setupEnvironment;
			material.setupEnvironment = (builder) =>
				new SpatialEnvironmentNode(
					setup.call(material, builder),
					material instanceof MeshStandardNodeMaterial,
					read(),
					geographic,
				) as never;
		},
		setSurfaceCandidates: surfaces.setCandidates,
		setGeographic(active: boolean) {
			geographic.value = active ? 1 : 0;
		},
		install(grid: SiteGrid, atlas: AtlasResult, surface?: SurfacePublication) {
			surfaces.install(surface);
			if (storage === null) {
				storage = makeTextures();
				field.value = storage.irradiance;
				moments.value = storage.moments;
				depth.value = storage.depth;
				meta.value = storage.meta;
			}
			for (const key of ['irradiance', 'moments', 'depth', 'meta'] as const) {
				const target = storage[key];
				const source = key === 'meta' ? atlas.sites : atlas[key];
				(target.image.data as typeof source).set(source);
				target.needsUpdate = true;
			}
			origin.value.set(...grid.origin);
			dimensions.value.set(...grid.dimensions);
			spacing.value = grid.spacing;
			far.value = grid.far;
			decode.value = 2 ** -atlas.exponent;
			enabled.value = 1;
		},
		detach() {
			enabled.value = 0;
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
	) {
		super();
	}

	setup(builder: Parameters<LightingNode['setup']>[0]) {
		if (this.prior?.isLightingNode === true) this.prior.setup(builder);
		const context = builder.context as { iblIrradiance: Node; irradiance: Node };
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

export function bindSkylightMaterial(
	material: Material,
	binding?: ReturnType<typeof createSkylightReceiver>,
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
	binding.bind(receiver);
	return receiver;
}
