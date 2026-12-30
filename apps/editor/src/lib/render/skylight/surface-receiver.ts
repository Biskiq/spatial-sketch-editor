import {
	DataTexture,
	FloatType,
	HalfFloatType,
	Matrix3,
	Matrix4,
	RGBAFormat,
	Vector3,
	type Object3D,
} from 'three';
import type { Node, NodeBuilder } from 'three/webgpu';
import { HIT_CHARTS } from './bounce-material';
import {
	attribute,
	Fn,
	If,
	Loop,
	dot,
	float,
	int,
	ivec2,
	mix,
	select,
	textureLoad,
	uniform,
	uniformTexture,
	vec2,
	vec3,
	vec4,
} from 'three/tsl';
import type { Way } from '../gpu-view/way';
import type { SurfaceLight, SurfaceVisibility } from './surface-field';
import {
	MAX_CHART_CUTS,
	MAX_SURFACE_CHARTS,
	packSurfaceCharts,
	SURFACE_BANKS,
	SURFACE_COLUMNS,
	SURFACE_NORMALS,
	surfaceTextureRows,
} from './surface-layout';
import { CHART_CUT_COLUMN, chartTapWeights } from './surface-taps';

export type SurfaceBank = 'direct' | 'display' | 'correction' | 'causticRaw' | 'causticReturn';
const BANKS = ['direct', 'display', 'correction', 'causticRaw', 'causticReturn'] as const;
/** Texels per chart row: five of frame, then every cut. */
const CHART_ROW = CHART_CUT_COLUMN + MAX_CHART_CUTS;

/** Rows of one bank addressing `capacity` samples (the coarse field plus every fine slot). */
const bankRows = (capacity: number) => Math.max(1, surfaceTextureRows(capacity) / SURFACE_BANKS);

/**
 * The banks stacked in one texture, so a receiver binds one sampler for every
 * bank it reads. A bank starts at row `BANKS.indexOf(bank) * bankRows(capacity)`.
 */
function makeValues(capacity: number) {
	const rows = BANKS.length * bankRows(capacity);
	return new DataTexture(
		new Uint16Array(4 * SURFACE_COLUMNS * rows),
		SURFACE_COLUMNS,
		rows,
		RGBAFormat,
		HalfFloatType,
	);
}

export type SurfacePublication = {
	light: SurfaceLight;
	visibility: SurfaceVisibility;
	objects: ReadonlyMap<Object3D, number>;
};

/** A surface that is drawn away from where its charts were laid out, or by another mesh. */
export type CarriedSurface = {
	readonly mesh: Object3D;
	/** The mesh that the charts were laid out for. */
	readonly solved: Object3D;
	/** The way that it went since, or `null` when it stands where it was. */
	readonly way: Pick<Way, 'back' | 'turn'> | null;
};

export type CausticNavigationLight = {
	readonly raw?: SurfaceLight | null;
	readonly ret?: SurfaceLight | null;
};

/** Validate one caustic chart bank before any receiver state is mutated. */
function validSurfaceLight(light: SurfaceLight | null | undefined, capacity: number): boolean {
	if (light === null || light === undefined) return true;
	if (!light || !(light.values instanceof Uint16Array)) return false;
	if (!Number.isFinite(light.decode) || light.decode <= 0) return false;
	return light.values.length <= capacity;
}

type ChartTextures = {
	readonly range: Node<'vec3'>;
	/** What takes the object back to where its charts are, and turns its normals back. */
	readonly back: Node<'mat4'>;
	readonly turnBack: Node<'mat3'>;
	/** One row per chart: its frame, then its cuts from `CHART_CUT_COLUMN`. */
	readonly meta: ReturnType<typeof uniformTexture>;
	readonly values: ReturnType<typeof uniformTexture>;
};

/** One bank's chart read; LF6 captures read only `direct`. */
/** An LF6 hit point carries its mesh's chart range; any other draw reads its own. */
function chartRange(range: ChartTextures['range'], builder: NodeBuilder): Node<'vec3'> {
	return builder.geometry.hasAttribute(HIT_CHARTS) ? attribute(HIT_CHARTS, 'vec3') : range;
}

function chartRead(textures: ChartTextures, bank: Node<'int'>, decode: Node<'float'>) {
	return Fn(([position, facing, shown]: Node<'vec3'>[], builder: NodeBuilder) => {
		const { meta, values } = textures;
		const place = textures.back.mul(vec4(position!, 1)).xyz.toVar();
		const geometric = textures.turnBack.mul(facing!).toVar();
		const shading = textures.turnBack.mul(shown!).toVar();
		const range = chartRange(textures.range, builder);
		const value = vec4(0).toVar();
		If(range.y.greaterThan(0), () => {
			Loop({ start: int(0), end: int(range.y) }, ({ i }) => {
				If(value.a.equal(0), () => {
					const row = int(range.x).add(i);
					const first = textureLoad(meta, ivec2(0, row)).toVar();
					const second = textureLoad(meta, ivec2(1, row)).toVar();
					const third = textureLoad(meta, ivec2(2, row)).toVar();
					const fourth = textureLoad(meta, ivec2(3, row)).toVar();
					const delta = place.sub(first.xyz);
					If(
						dot(second.xyz, geometric)
							.greaterThan(0.9999)
							.and(dot(second.xyz, delta).abs().lessThan(0.001)),
						() => {
							const b = dot(delta, third.xyz).toVar();
							const c = dot(delta, fourth.xyz).toVar();
							const inside = select(fourth.w.greaterThan(0), b.max(c), b.add(c));
							If(
								b
									.greaterThanEqual(-1e-4)
									.and(c.greaterThanEqual(-1e-4))
									.and(inside.lessThanEqual(1.0001)),
								() => {
									const tangent = textureLoad(meta, ivec2(4, row)).toVar();
									const width = int(second.w);
									const extent = vec2(second.w, third.w).sub(1);
									const rectangle = fourth.w.greaterThan(0);
									const p = vec2(select(rectangle, b, b.div(c.oneMinus().max(1e-5))), c)
										.clamp(0, 1)
										.mul(extent)
										.toVar();
									const a = ivec2(p.floor()).toVar();
									const z = ivec2(p.ceil()).toVar();
									const w = chartTapWeights(meta, row, tangent.w, rectangle, vec2(b, c), extent, p);
									const sum = w.x.add(w.y, w.z, w.w).toVar();
									If(sum.greaterThan(0).and(tangent.w.greaterThanEqual(0)), () => {
										const spatial = (normalIndex: Node<'int'>) => {
											const tap = (x: Node<'int'>, y: Node<'int'>) => {
												const index = int(first.w)
													.add(y.mul(width))
													.add(x)
													.mul(int(SURFACE_NORMALS))
													.add(normalIndex)
													.toVar();
												return textureLoad(
													values,
													ivec2(
														index.mod(int(SURFACE_COLUMNS)),
														index.div(int(SURFACE_COLUMNS)).add(bank),
													),
												).rgb;
											};
											return tap(a.x, a.y)
												.mul(w.x)
												.add(tap(z.x, a.y).mul(w.y), tap(a.x, z.y).mul(w.z), tap(z.x, z.y).mul(w.w))
												.div(sum);
										};
										const light = vec3(0).toVar();
										If(dot(second.xyz, shading).greaterThan(0.99999), () => {
											light.assign(spatial(int(4)));
										}).Else(() => {
											const axis = tangent.xyz;
											const azimuth = vec2(
												dot(axis, shading),
												dot(second.xyz.cross(axis), shading),
											);
											const uv = azimuth
												.div(dot(second.xyz, shading).max(1e-5))
												.clamp(-1, 1)
												.add(1)
												.toVar();
											const lo = ivec2(uv.floor()).toVar();
											const hi = ivec2(uv.ceil()).toVar();
											const blend = uv.fract().toVar();
											const angular = (x: Node<'int'>, y: Node<'int'>) =>
												spatial(y.mul(int(3)).add(x));
											light.assign(
												mix(
													mix(angular(lo.x, lo.y), angular(hi.x, lo.y), blend.x),
													mix(angular(lo.x, hi.y), angular(hi.x, hi.y), blend.x),
													blend.y,
												),
											);
										});
										value.assign(vec4(vec3(light).mul(decode), float(1)));
									});
								},
							);
						},
					);
				});
			});
		});
		return value;
	});
}

export function createSurfaceReceiver() {
	const empty = new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType);
	empty.needsUpdate = true;
	const meta = uniformTexture(empty);
	const values = uniformTexture(empty);
	// LF6 captures read only the direct-sky bank, so a bounce can never sample itself.
	// The correction bank serves the direct-response channel alone; the two
	// caustic banks are the WS2 navigation term (raw local irradiance and
	// irradiance that comes back from the surfaces it lit).
	const banks = {
		direct: { row: uniform(0, 'int'), decode: uniform(1) },
		display: { row: uniform(0, 'int'), decode: uniform(1) },
		correction: { row: uniform(0, 'int'), decode: uniform(1) },
		causticRaw: { row: uniform(0, 'int'), decode: uniform(1) },
		causticReturn: { row: uniform(0, 'int'), decode: uniform(1) },
	};
	let candidates = new WeakSet<Object3D>();
	const objectRanges = new Map<Object3D, Vector3>();
	let installedVisibility: SurfaceVisibility | undefined;
	const noCharts = new Vector3();
	const pending = new Vector3(0, 0, 1);
	const range = uniform(new Vector3()).onObjectUpdate(({ object }) => {
		if (!object || !candidates.has(object)) return noCharts;
		return objectRanges.get(object) ?? pending;
	});
	let storage: {
		capacity: number;
		meta: DataTexture;
		values: DataTexture;
		/** Each bank's region of `values`. */
		direct: Uint16Array;
		display: Uint16Array;
		correction: Uint16Array;
		causticRaw: Uint16Array;
		causticReturn: Uint16Array;
	} | null = null;
	const allocate = (capacity: number) => {
		const texture = makeValues(capacity);
		const data = texture.image.data as Uint16Array;
		const size = 4 * SURFACE_COLUMNS * bankRows(capacity);
		for (const [index, bank] of BANKS.entries()) banks[bank].row.value = index * bankRows(capacity);
		values.value = texture;
		return {
			capacity,
			values: texture,
			direct: data.subarray(0, size),
			display: data.subarray(size, 2 * size),
			correction: data.subarray(2 * size, 3 * size),
			causticRaw: data.subarray(3 * size, 4 * size),
			causticReturn: data.subarray(4 * size, 5 * size),
		};
	};

	const ways = new Map<Object3D, { readonly back: Matrix4; readonly turnBack: Matrix3 }>();
	const nowhere = { back: new Matrix4(), turnBack: new Matrix3() };
	const wayOf = (object: Object3D | null) => (object && ways.get(object)) || nowhere;
	const back = uniform(new Matrix4()).onObjectUpdate(({ object }) => wayOf(object).back);
	const turnBack = uniform(new Matrix3()).onObjectUpdate(({ object }) => wayOf(object).turnBack);
	const textures = { range, back, turnBack, meta, values };

	return {
		read: {
			direct: chartRead(textures, banks.direct.row, banks.direct.decode),
			display: chartRead(textures, banks.display.row, banks.display.decode),
			correction: chartRead(textures, banks.correction.row, banks.correction.decode),
			causticRaw: chartRead(textures, banks.causticRaw.row, banks.causticRaw.decode),
			causticReturn: chartRead(textures, banks.causticReturn.row, banks.causticReturn.decode),
		},
		/** Sides wait for their chart; horizontal receivers keep the sparse
		 * field until their chart installs, so coarse recovery is unchanged. */
		needsLocal: (geometric: Node<'vec3'>, builder: NodeBuilder) =>
			chartRange(range, builder).z.greaterThan(0).and(geometric.y.abs().lessThanEqual(0.999)),
		/** What `range` resolves to for `object`'s own draws. */
		rangeOf(object: Object3D): readonly [number, number, number] {
			const value = !candidates.has(object) ? noCharts : (objectRanges.get(object) ?? pending);
			return [value.x, value.y, value.z];
		},
		setCandidates(next: WeakSet<Object3D>) {
			candidates = next;
		},
		/** Draws surfaces with their charts elsewhere, until the next publication lays out new ones. */
		carry(carried: readonly CarriedSurface[]) {
			ways.clear();
			for (const { mesh, solved, way } of carried) {
				const own = objectRanges.get(solved);
				if (own) objectRanges.set(mesh, own);
				if (candidates.has(solved)) candidates.add(mesh);
				if (way)
					ways.set(mesh, {
						back: new Matrix4().fromArray([...way.back, 0, 0, 0, 1]).transpose(),
						turnBack: new Matrix3().fromArray(way.turn),
					});
			}
		},
		install(publication?: SurfacePublication) {
			ways.clear();
			if (!publication) {
				objectRanges.clear();
				installedVisibility = undefined;
				return;
			}
			const { light, visibility, objects } = publication;
			if (storage !== null && storage.capacity !== visibility.capacity) {
				// I2 pressure or recovery resized the field: the old banks retire here.
				storage.values.dispose();
				Object.assign(storage, allocate(visibility.capacity));
			}
			if (storage === null) {
				storage = {
					meta: new DataTexture(
						new Float32Array(4 * CHART_ROW * MAX_SURFACE_CHARTS),
						CHART_ROW,
						MAX_SURFACE_CHARTS,
						RGBAFormat,
						FloatType,
					),
					...allocate(visibility.capacity),
				};
				meta.value = storage.meta;
			}
			if (installedVisibility !== visibility) {
				objectRanges.clear();
				for (const [object, index] of objects) {
					objectRanges.set(
						object,
						new Vector3(visibility.ranges[2 * index], visibility.ranges[2 * index + 1], 1),
					);
				}
				const rows = storage.meta.image.data as Float32Array;
				const frames = packSurfaceCharts(visibility.charts);
				for (const [chartIndex, chart] of visibility.charts.entries()) {
					const at = 4 * CHART_ROW * chartIndex;
					rows.set(frames.subarray(20 * chartIndex, 20 * chartIndex + 20), at);
					for (const [cutIndex, segment] of (chart.cuts ?? []).entries()) {
						rows.set(segment, at + 4 * (CHART_CUT_COLUMN + cutIndex));
					}
				}
				storage.meta.needsUpdate = true;
				installedVisibility = visibility;
			}
			for (const bank of ['direct', 'display'] as const) {
				storage[bank].set(light.values);
				banks[bank].decode.value = light.decode;
			}
			// A new LF5 publication retires any correction or caustic bank built
			// against the old layout.
			for (const bank of ['correction', 'causticRaw', 'causticReturn'] as const) {
				storage[bank].fill(0);
				banks[bank].decode.value = 1;
			}
			storage.values.needsUpdate = true;
		},
		/** Publish sky plus one diffuse bounce for display; `null` restores direct sky. */
		installDisplay(light: SurfaceLight | null) {
			if (storage === null) return;
			storage.display.set(light?.values ?? storage.direct);
			storage.values.needsUpdate = true;
			banks.display.decode.value = light?.decode ?? banks.direct.decode.value;
		},
		/** The texture and first row of the display bank, for a frame that is worked out on the GPU. */
		displayTarget: (bank: 'display' | 'correction') =>
			storage && { texture: storage.values, row: banks[bank].row.value as number },
		decodeDisplay(bank: 'display' | 'correction', decode: number) {
			banks[bank].decode.value = decode;
		},
		/** The signed settled direct correction; `null` clears it. */
		installDisplayCorrection(light: SurfaceLight | null) {
			if (storage === null) return;
			const values = storage.correction;
			if (light) {
				values.set(light.values);
				banks.correction.decode.value = light.decode;
			} else {
				values.fill(0);
				banks.correction.decode.value = 1;
			}
			storage.values.needsUpdate = true;
		},
		/**
		 * Validate both chart navigation banks without mutating receiver state.
		 * The owner calls this before changing its own site bank so installation is
		 * all-or-nothing.
		 */
		validateCausticNavigation(light: CausticNavigationLight | null): boolean {
			if (storage === null) return false;
			return (
				validSurfaceLight(light?.raw ?? null, storage.causticRaw.length) &&
				validSurfaceLight(light?.ret ?? null, storage.causticReturn.length)
			);
		},
		/**
		 * G4 Stage 6b WS2 · chart navigation banks. `raw` is local incident Q
		 * irradiance (shaded once by the material's direct response); `ret` is the
		 * irradiance that comes back from lit surfaces. `null` withdraws both
		 * without uploading texture bytes. Returns false when the bank is invalid
		 * and leaves both channels unchanged for the owner to fail closed.
		 */
		installCausticNavigation(light: CausticNavigationLight | null): boolean {
			if (storage === null) return false;
			const raw = light?.raw ?? null;
			const ret = light?.ret ?? null;
			if (
				!validSurfaceLight(raw, storage.causticRaw.length) ||
				!validSurfaceLight(ret, storage.causticReturn.length)
			) {
				return false;
			}
			const set = (bank: 'causticRaw' | 'causticReturn', value: SurfaceLight | null) => {
				if (value) {
					const target = storage![bank];
					target.fill(0);
					target.set(value.values);
					banks[bank].decode.value = value.decode;
				} else {
					banks[bank].decode.value = 1;
				}
			};
			set('causticRaw', raw);
			set('causticReturn', ret);
			// Only upload when new chart values were written; a withdraw or decode
			// reset changes uniforms alone.
			if (raw !== null || ret !== null) storage.values.needsUpdate = true;
			return true;
		},
		/** Read-only inspection snapshot for tests and qualification evidence. */
		inspectCausticNavigation() {
			if (storage === null) return null;
			return {
				raw: {
					row: banks.causticRaw.row.value,
					decode: banks.causticRaw.decode.value,
					values: storage.causticRaw.slice(),
				},
				ret: {
					row: banks.causticReturn.row.value,
					decode: banks.causticReturn.decode.value,
					values: storage.causticReturn.slice(),
				},
				version: storage.values.version,
			};
		},
		/** Bytes of one allocated bank (one of the five stacked chart banks). */
		bankBytes: () => (storage === null ? 0 : storage.direct.byteLength),
		/** Bytes of the whole five-bank chart values stack. */
		banksBytes: () => (storage === null ? 0 : BANKS.length * storage.direct.byteLength),
		dispose() {
			objectRanges.clear();
			storage?.meta.dispose();
			storage?.values.dispose();
			empty.dispose();
		},
	};
}
