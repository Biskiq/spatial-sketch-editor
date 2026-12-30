import type { Node as Tsl } from 'three/webgpu';
import { LightingNode, MeshLambertNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
	DataTexture,
	FloatType,
	HalfFloatType,
	LinearFilter,
	Matrix4,
	RedFormat,
	RGFormat,
	RGBAFormat,
	Vector2,
	Vector3,
	Vector4,
	type Texture,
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
import type { CausticView } from '../live-light/stage';
import type { AtlasResult } from './atlas';
import { HIT_FACING } from './bounce-material';
import { bindSkylightMaterial, createMaterialBinding } from './environment-binding';
import type { SurfaceLight } from './surface-field';
import {
	createSurfaceReceiver,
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

const [SITE_ATLAS_WIDTH, SITE_ATLAS_HEIGHT] = atlasDimensions(MAX_SITES, IRRADIANCE_SIZE + 2);
const SITE_ATLAS_VALUES = 4 * SITE_ATLAS_WIDTH * SITE_ATLAS_HEIGHT;

/** One fixed-size texture set per receiver. The renderer queues its texture
 * updates before the first draw that reads the new epoch. Texture bindings
 * therefore stay stable across both backends' bind-group caches. The WS2
 * caustic site atlas is allocated lazily on its first navigation install so a
 * G4-off scene carries none of its capacity. */
function makeTextures() {
	const [mw, mh] = atlasDimensions(MAX_SITES, MOMENT_SIZE + 2);
	const tile = () =>
		new DataTexture(
			new Uint16Array(SITE_ATLAS_VALUES),
			SITE_ATLAS_WIDTH,
			SITE_ATLAS_HEIGHT,
			RGBAFormat,
			HalfFloatType,
		);
	// LF5 direct sky is read only by LF6 captures; display carries LF6 once ready.
	// `correction` is the signed G1 settled direct term, shaded as direct light.
	const irradiance = tile();
	const display = tile();
	const correction = tile();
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
	for (const item of [irradiance, display, correction, moments])
		item.minFilter = item.magFilter = LinearFilter;
	return { irradiance, display, correction, moments, depth, meta };
}

type ReceiverUniforms = ReturnType<typeof receiverUniforms>;

function receiverUniforms(zeroHalf: DataTexture, zeroFloat: DataTexture) {
	return {
		field: uniformTexture(zeroHalf),
		displayField: uniformTexture(zeroHalf),
		correctionField: uniformTexture(zeroHalf),
		causticField: uniformTexture(zeroHalf),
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
		correctionDecode: uniform(1),
		correctionEnabled: uniform(0),
		causticDecode: uniform(1),
		causticEnabled: uniform(0),
		causticReturnEnabled: uniform(0),
		/** Caustic light as one view sees it: a picture, how it was taken, and how to read it. */
		thrown: uniformTexture(zeroHalf),
		thrownView: uniform(new Matrix4()),
		thrownEye: uniform(new Vector3()),
		thrownSize: uniform(new Vector2(1, 1)),
		thrownDecode: uniform(0),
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
	const {
		field,
		displayField,
		correctionField,
		causticField,
		moments,
		depth,
		meta,
		origin,
		dimensions,
		spacing,
		rows,
		far,
	} = uniforms;
	const {
		decode,
		displayDecode,
		correctionDecode,
		correctionEnabled,
		causticDecode,
		causticEnabled,
		causticReturnEnabled,
		enabled,
	} = uniforms;
	const irradiance =
		bank === 'direct'
			? field
			: bank === 'display'
				? displayField
				: bank === 'correction'
					? correctionField
					: causticField;
	const scale =
		bank === 'direct'
			? decode
			: bank === 'display'
				? displayDecode
				: bank === 'correction'
					? correctionDecode
					: bank === 'causticRaw'
						? causticDecode
						: decode;
	const gate =
		bank === 'correction'
			? correctionEnabled
			: bank === 'causticRaw'
				? causticEnabled
				: bank === 'causticReturn'
					? causticReturnEnabled
					: null;
	const latticeEnabled = bank === 'causticReturn' ? enabled.mul(0) : enabled;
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
			latticeEnabled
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
		const value = select(
			cached.a.greaterThan(0),
			cached.rgb,
			summed.mul(scale).div(total.max(1e-20)),
		);
		// The correction and caustic banks can be retired without detaching the
		// receiver: LF5's fallback keeps the display read live while these terms
		// must not add stale light.
		return gate === null ? value : value.mul(gate);
	});
}

/** Caustic light on a point, if the view that it was found for sees that point. */
function thrownRead({ thrown, thrownView, thrownEye, thrownSize, thrownDecode }: ReceiverUniforms) {
	return Fn(() => {
		const sum = vec3(0).toVar();
		const total = float(0).toVar();
		If(thrownDecode.greaterThan(0), () => {
			const clip = thrownView.mul(vec4(positionWorld, 1)).toVar();
			If(clip.w.greaterThan(0), () => {
				const at = clip.xy
					.div(clip.w)
					.mul(vec2(0.5, -0.5))
					.add(0.5)
					.mul(thrownSize)
					.sub(0.5)
					.toVar();
				const base = at.floor().toVar();
				const share = at.fract().toVar();
				const far = positionWorld.distance(thrownEye).toVar();
				Loop(4, ({ i }) => {
					const corner = vec2(i.mod(int(2)), i.div(int(2)));
					const pixel = base.add(corner).toVar();
					const inside = pixel
						.greaterThanEqual(vec2(0))
						.all()
						.and(pixel.lessThan(thrownSize).all());
					If(inside, () => {
						const light = textureLoad(thrown, ivec2(pixel)).toVar();
						// Another surface is seen there.
						const same = light.a.equal(0).or(light.a.sub(far).abs().lessThan(far.mul(0.03)));
						If(same, () => {
							const weights = mix(share.oneMinus(), share, corner);
							const weight = weights.x.mul(weights.y);
							sum.addAssign(light.rgb.mul(weight));
							total.addAssign(weight);
						});
					});
				});
			});
		});
		return sum.mul(thrownDecode).div(total.max(1e-4));
	});
}

export function createSkylightReceiver() {
	const surfaces = createSurfaceReceiver();
	const zeroHalf = new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType);
	const zeroFloat = new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType);
	zeroHalf.needsUpdate = zeroFloat.needsUpdate = true;
	const uniforms = receiverUniforms(zeroHalf, zeroFloat);
	const {
		field,
		displayField,
		correctionField,
		causticField,
		moments,
		depth,
		meta,
		origin,
		dimensions,
		spacing,
		far,
	} = uniforms;
	const {
		decode,
		displayDecode,
		correctionDecode,
		correctionEnabled,
		causticDecode,
		causticEnabled,
		causticReturnEnabled,
		enabled,
		geographic,
		latticeKnown,
		openSky,
		footprint,
	} = uniforms;

	const read = {
		direct: lightingRead(uniforms, surfaces, 'direct'),
		display: lightingRead(uniforms, surfaces, 'display'),
		correction: lightingRead(uniforms, surfaces, 'correction'),
		causticRaw: lightingRead(uniforms, surfaces, 'causticRaw'),
		causticReturn: lightingRead(uniforms, surfaces, 'causticReturn'),
	};
	const exteriorGround = exteriorGroundRead(uniforms, () => read.display());
	const binding = createMaterialBinding({
		enabled,
		geographic,
		display: read.display,
		direct: read.direct,
		correction: read.correction,
		caustic: () => read.causticRaw().add(thrownRead(uniforms)()),
		causticReturn: read.causticReturn,
		ground: exteriorGround,
	});

	let storage: (ReturnType<typeof makeTextures> & { causticField?: DataTexture }) | null = null;
	const causticInvalidationListeners = new Set<() => void>();
	let thrownTexture: DataTexture | null = null;
	let thrownScale = 0;
	let causticSiteInstalled = false;
	let causticChartInstalled = false;
	let causticPresentationEnabled = true;
	let causticReturnPresentationEnabled = true;

	/** Apply the presentation gate without changing the installed bank or uniforms. */
	function applyCausticPresentation(): void {
		causticEnabled.value = causticPresentationEnabled && causticSiteInstalled ? 1 : 0;
		causticReturnEnabled.value = causticReturnPresentationEnabled && causticChartInstalled ? 1 : 0;
		// Never both that which was found for one view and that which holds for all.
		const settled = causticSiteInstalled || causticChartInstalled;
		uniforms.thrownDecode.value = causticPresentationEnabled && !settled ? thrownScale : 0;
	}

	function clearCausticNavigationBanks(): void {
		// Withdrawal disables both reads and resets decodes; it never zero-fills or
		// uploads either caustic texture. Bytes transfer only when a new bank installs.
		causticSiteInstalled = false;
		causticChartInstalled = false;
		causticEnabled.value = 0;
		causticReturnEnabled.value = 0;
		causticDecode.value = 1;
		surfaces.installCausticNavigation(null);
	}

	/** Withdraw the raster navigation term synchronously on the next draw. */
	function clearCausticNavigation(): void {
		clearCausticNavigationBanks();
	}

	/** Internal retirement (new sky/display, detach, forget, dispose): also notify the controller. */
	function retireCausticNavigation(): void {
		clearCausticNavigationBanks();
		for (const listener of [...causticInvalidationListeners]) listener();
	}

	return {
		/** Keep a stable node across publication and source edits. `content` is
		 * the material's descriptor identity without per-scope bindings. */
		bind: binding.bind,
		/**
		 * Bind the World environment's lit ground as eligible exterior ground. It is
		 * never an LF5/LF6 participant (LF6 already reads the open ground as the
		 * product's analytic ground radiance), so it has no capture or hit variant
		 * and no content key: nothing it shows is captured back into the bounce.
		 */
		bindExteriorGround: binding.bindExteriorGround,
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
		contentKey: binding.contentKey,
		/** A view-independent diffuse twin that reads only LF5 direct sky. */
		captureVariant: binding.captureVariant,
		/** The capture lobe drawn at LF6 hit points (see bounce-hits). */
		hitVariant: binding.hitVariant,
		/** The surface-chart range a mesh's own draws read; LF6 hit points carry it. */
		surfaceRange: surfaces.rangeOf,
		setSurfaceCandidates: surfaces.setCandidates,
		carrySurfaces: surfaces.carry,
		setGeographic(active: boolean) {
			geographic.value = active ? 1 : 0;
		},
		install(grid: SiteGrid, atlas: AtlasResult, surface?: SurfacePublication) {
			surfaces.install(surface);
			if (storage === null) {
				storage = makeTextures();
				field.value = storage.irradiance;
				displayField.value = storage.display;
				correctionField.value = storage.correction;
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
			(storage.correction.image.data as Uint16Array).fill(0);
			storage.correction.needsUpdate = true;
			correctionDecode.value = 1;
			correctionEnabled.value = 0;
			retireCausticNavigation();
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
				/** The signed settled direct correction, shaded as direct light. */
				direct?: {
					irradiance: Uint16Array;
					exponent: number;
					surface?: SurfaceLight;
				};
			} | null,
		) {
			if (storage === null) return;
			// A new display layout retires the navigation bank built for the old one.
			retireCausticNavigation();
			const source = bounce?.irradiance ?? (storage.irradiance.image.data as Uint16Array);
			(storage.display.image.data as Uint16Array).set(source);
			storage.display.needsUpdate = true;
			displayDecode.value = bounce === null ? decode.value : 2 ** -bounce.exponent;
			surfaces.installDisplay(bounce?.surface ?? null);
			const direct = bounce?.direct;
			correctionEnabled.value = direct ? 1 : 0;
			if (direct) {
				(storage.correction.image.data as Uint16Array).set(direct.irradiance);
				storage.correction.needsUpdate = true;
				correctionDecode.value = 2 ** -direct.exponent;
				surfaces.installDisplayCorrection(direct.surface ?? null);
			} else {
				correctionDecode.value = 1;
				surfaces.installDisplayCorrection(null);
			}
		},
		/**
		 * Where the display bank lives on the GPU. Light that follows a moving lamp is written there
		 * each frame; the settled bank stays as it was installed and returns with its next upload.
		 */
		displayTargets: () =>
			storage && {
				sites: { texture: storage.display, row: 0 },
				charts: surfaces.displayTarget('display'),
				veil: {
					sites: { texture: storage.correction, row: 0 },
					charts: surfaces.displayTarget('correction'),
				},
			},
		/** What turns the values of a frame that was written there into light. */
		decodeDisplay(sites: number | undefined, charts: number | undefined) {
			if (sites !== undefined) displayDecode.value = sites;
			if (charts !== undefined) surfaces.decodeDisplay('display', charts);
		},
		/** The same for what is hidden of area lamps, which then takes effect. */
		decodeVeil(sites: number, charts: number | undefined) {
			correctionDecode.value = sites;
			if (charts !== undefined) surfaces.decodeDisplay('correction', charts);
			correctionEnabled.value = 1;
		},
		/**
		 * G4 Stage 6b WS2 · publish the raster navigation bank for the current
		 * display layout. `null` withdraws the term at once. Returns false when the
		 * storage is absent or any bank scale/length is invalid; validation happens
		 * before mutation so both channels fail closed together and no bytes upload.
		 */
		installCausticNavigation(
			bank: {
				readonly irradiance: Uint16Array;
				readonly exponent: number;
				readonly surface?: SurfaceLight | null;
				readonly returnSurface?: SurfaceLight | null;
			} | null,
		): boolean {
			if (storage === null) return false;
			if (bank === null) {
				clearCausticNavigation();
				return true;
			}
			const raw = bank.surface ?? null;
			const ret = bank.returnSurface ?? null;
			const exponentOk = typeof bank.exponent === 'number' && Number.isFinite(bank.exponent);
			const scale = exponentOk ? 2 ** -bank.exponent : Number.NaN;
			const validSite =
				bank.irradiance instanceof Uint16Array &&
				bank.irradiance.length <= SITE_ATLAS_VALUES &&
				exponentOk &&
				Number.isFinite(scale) &&
				scale > 0;
			if (!validSite || !surfaces.validateCausticNavigation({ raw, ret })) {
				clearCausticNavigationBanks();
				return false;
			}
			if (storage.causticField === undefined) {
				const texture = new DataTexture(
					new Uint16Array(SITE_ATLAS_VALUES),
					SITE_ATLAS_WIDTH,
					SITE_ATLAS_HEIGHT,
					RGBAFormat,
					HalfFloatType,
				);
				texture.minFilter = texture.magFilter = LinearFilter;
				storage.causticField = texture;
				causticField.value = texture;
			}
			const site = storage.causticField.image.data as Uint16Array;
			// The worker packs site tiles for the active LF grid rows only. The
			// receiver texture is the fixed full atlas, so the packed rows are a
			// contiguous prefix; copy into a zeroed atlas and keep the channel live.
			const siteEnabled = bank.irradiance.length > 0 || raw !== null;
			if (siteEnabled) {
				site.fill(0);
				if (bank.irradiance.length > 0) site.set(bank.irradiance);
				storage.causticField.needsUpdate = true;
			}
			if (!surfaces.installCausticNavigation({ raw, ret })) {
				clearCausticNavigationBanks();
				return false;
			}
			causticDecode.value = scale;
			causticSiteInstalled = siteEnabled;
			causticChartInstalled = ret !== null;
			applyCausticPresentation();
			return true;
		},
		clearCausticNavigation,
		/** Whether settled caustic light is on screen. */
		hasCaustics: () => causticSiteInstalled || causticChartInstalled,
		/** Whether light that went through glass is in the picture, for this view or for all. */
		showsThrown: () =>
			causticPresentationEnabled &&
			(causticSiteInstalled || causticChartInstalled || thrownScale > 0),
		/** Whether surfaces show what they send on of caustic light; only a comparison turns it off. */
		showsReturn: () => causticReturnPresentationEnabled,
		/** Shows caustic light that was found for one view; its picture is written by whoever asks. */
		causticView(view: CausticView | null): Texture | null {
			thrownScale = view?.decode ?? 0;
			applyCausticPresentation();
			if (!view) return null;
			const { width, height, full, eye } = view;
			if (thrownTexture?.image.width !== width || thrownTexture.image.height !== height) {
				thrownTexture?.dispose();
				thrownTexture = new DataTexture(
					new Uint16Array(4 * width * height),
					width,
					height,
					RGBAFormat,
					HalfFloatType,
				);
				thrownTexture.needsUpdate = true;
				uniforms.thrown.value = thrownTexture;
			}
			uniforms.thrownView.value.fromArray(full);
			uniforms.thrownEye.value.set(...eye);
			uniforms.thrownSize.value.set(width, height);
			return thrownTexture;
		},
		/**
		 * Qualification/tests: suppress only the raster navigation presentation for
		 * a live-pixel A/B comparison. The installed bank, controller and request
		 * state stay unchanged; enabling restores the same cells without upload.
		 */
		setCausticNavigationPresentation(enabled: boolean, returned = enabled): boolean {
			causticPresentationEnabled = enabled;
			causticReturnPresentationEnabled = returned;
			applyCausticPresentation();
			return causticPresentationEnabled;
		},
		/** Subscribe to receiver-side navigation invalidation (display/sky/detach/forget/dispose). */
		subscribeCausticNavigationInvalidated(listener: () => void): () => void {
			causticInvalidationListeners.add(listener);
			return () => causticInvalidationListeners.delete(listener);
		},
		/** Read-only inspection snapshot for tests and qualification evidence. */
		inspectCausticNavigation() {
			if (storage === null) return null;
			return {
				rawEnabled: causticEnabled.value === 1,
				returnEnabled: causticReturnEnabled.value === 1,
				siteDecode: causticDecode.value,
				siteAllocated: storage.causticField !== undefined,
				siteVersion: storage.causticField?.version ?? 0,
				site: storage.causticField
					? (storage.causticField.image.data as Uint16Array).slice()
					: new Uint16Array(0),
				surfaces: surfaces.inspectCausticNavigation(),
			};
		},
		/** GPU bytes of the LF6 display state (sparse tiles, site field and all five
		 * stacked chart banks: direct, display, correction, caustic raw/return). */
		displayBytes: () =>
			storage === null
				? 0
				: (storage.display.image.data as Uint16Array).byteLength +
					(storage.correction.image.data as Uint16Array).byteLength +
					((storage.causticField?.image.data as Uint16Array | undefined)?.byteLength ?? 0) +
					surfaces.banksBytes(),
		detach() {
			enabled.value = 0;
			correctionEnabled.value = 0;
			retireCausticNavigation();
		},
		/** A confirmed empty World: no lattice, and no obsolete extent left to shadow the ground. */
		forget() {
			enabled.value = 0;
			correctionEnabled.value = 0;
			retireCausticNavigation();
			latticeKnown.value = 0;
		},
		dispose() {
			surfaces.dispose();
			enabled.value = 0;
			retireCausticNavigation();
			causticInvalidationListeners.clear();
			if (storage !== null) {
				for (const item of Object.values(storage)) item.dispose();
				storage = null;
			}
			thrownScale = 0;
			applyCausticPresentation();
			thrownTexture?.dispose();
			thrownTexture = null;
			zeroHalf.dispose();
			zeroFloat.dispose();
		},
	};
}

export { bindSkylightMaterial };
