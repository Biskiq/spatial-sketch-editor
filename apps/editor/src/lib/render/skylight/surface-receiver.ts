import { DataTexture, FloatType, HalfFloatType, RGBAFormat, Vector3, type Object3D } from 'three';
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
import type { SurfaceLight, SurfaceVisibility } from './surface-field';
import {
	MAX_CHART_CUTS,
	MAX_SURFACE_CHARTS,
	packSurfaceCharts,
	SURFACE_COLUMNS,
	SURFACE_NORMALS,
} from './surface-layout';
import { chartTapWeights } from './surface-taps';

export type SurfaceBank = 'direct' | 'display' | 'correction';

/** A bank addressing `capacity` samples (the coarse field plus every fine slot). */
function makeValues(capacity: number) {
	const rows = Math.ceil((capacity * SURFACE_NORMALS) / SURFACE_COLUMNS);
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

type ChartTextures = {
	readonly range: Node<'vec3'>;
	readonly meta: ReturnType<typeof uniformTexture>;
	readonly cuts: ReturnType<typeof uniformTexture>;
};

/** One bank's chart read; LF6 captures read only `direct`. */
/** An LF6 hit point carries its mesh's chart range; any other draw reads its own. */
function chartRange(range: ChartTextures['range'], builder: NodeBuilder): Node<'vec3'> {
	return builder.geometry.hasAttribute(HIT_CHARTS) ? attribute(HIT_CHARTS, 'vec3') : range;
}

function chartRead(
	textures: ChartTextures,
	values: ReturnType<typeof uniformTexture>,
	decode: Node<'float'>,
) {
	return Fn(([position, geometric, shading]: Node<'vec3'>[], builder: NodeBuilder) => {
		const { meta, cuts } = textures;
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
					const delta = position!.sub(first.xyz);
					If(
						dot(second.xyz, geometric!)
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
									const w = chartTapWeights(cuts, row, tangent.w, rectangle, vec2(b, c), extent, p);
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
													ivec2(index.mod(int(SURFACE_COLUMNS)), index.div(int(SURFACE_COLUMNS))),
												).rgb;
											};
											return tap(a.x, a.y)
												.mul(w.x)
												.add(tap(z.x, a.y).mul(w.y), tap(a.x, z.y).mul(w.z), tap(z.x, z.y).mul(w.w))
												.div(sum);
										};
										const light = vec3(0).toVar();
										If(dot(second.xyz, shading!).greaterThan(0.99999), () => {
											light.assign(spatial(int(4)));
										}).Else(() => {
											const axis = tangent.xyz;
											const azimuth = vec2(
												dot(axis, shading!),
												dot(second.xyz.cross(axis), shading!),
											);
											const uv = azimuth
												.div(dot(second.xyz, shading!).max(1e-5))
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
	const cuts = uniformTexture(empty);
	// LF6 captures read only the direct-sky bank, so a bounce can never sample itself.
	// The correction bank serves the direct-response channel alone.
	const banks = {
		direct: { values: uniformTexture(empty), decode: uniform(1) },
		display: { values: uniformTexture(empty), decode: uniform(1) },
		correction: { values: uniformTexture(empty), decode: uniform(1) },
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
		cuts: DataTexture;
		direct: DataTexture;
		display: DataTexture;
		correction: DataTexture;
	} | null = null;

	const textures = { range, meta, cuts };

	return {
		read: {
			direct: chartRead(textures, banks.direct.values, banks.direct.decode),
			display: chartRead(textures, banks.display.values, banks.display.decode),
			correction: chartRead(textures, banks.correction.values, banks.correction.decode),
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
		install(publication?: SurfacePublication) {
			if (!publication) {
				objectRanges.clear();
				installedVisibility = undefined;
				return;
			}
			const { light, visibility, objects } = publication;
			if (storage !== null && storage.capacity !== visibility.capacity) {
				// I2 pressure or recovery resized the field: the old banks retire here.
				for (const bank of ['direct', 'display', 'correction'] as const) storage[bank].dispose();
				Object.assign(storage, {
					capacity: visibility.capacity,
					direct: makeValues(visibility.capacity),
					display: makeValues(visibility.capacity),
					correction: makeValues(visibility.capacity),
				});
				banks.direct.values.value = storage.direct;
				banks.display.values.value = storage.display;
				banks.correction.values.value = storage.correction;
			}
			if (storage === null) {
				storage = {
					meta: new DataTexture(
						new Float32Array(20 * MAX_SURFACE_CHARTS),
						5,
						MAX_SURFACE_CHARTS,
						RGBAFormat,
						FloatType,
					),
					cuts: new DataTexture(
						new Float32Array(4 * MAX_CHART_CUTS * MAX_SURFACE_CHARTS),
						MAX_CHART_CUTS,
						MAX_SURFACE_CHARTS,
						RGBAFormat,
						FloatType,
					),
					capacity: visibility.capacity,
					direct: makeValues(visibility.capacity),
					display: makeValues(visibility.capacity),
					correction: makeValues(visibility.capacity),
				};
				meta.value = storage.meta;
				banks.direct.values.value = storage.direct;
				banks.display.values.value = storage.display;
				banks.correction.values.value = storage.correction;
				cuts.value = storage.cuts;
			}
			if (installedVisibility !== visibility) {
				objectRanges.clear();
				for (const [object, index] of objects) {
					objectRanges.set(
						object,
						new Vector3(visibility.ranges[2 * index], visibility.ranges[2 * index + 1], 1),
					);
				}
				(storage.meta.image.data as Float32Array).set(packSurfaceCharts(visibility.charts));
				storage.meta.needsUpdate = true;
				const cutData = storage.cuts.image.data as Float32Array;
				for (const [chartIndex, chart] of visibility.charts.entries()) {
					for (const [cutIndex, segment] of (chart.cuts ?? []).entries()) {
						cutData.set(segment, 4 * (chartIndex * MAX_CHART_CUTS + cutIndex));
					}
				}
				storage.cuts.needsUpdate = true;
				installedVisibility = visibility;
			}
			for (const bank of ['direct', 'display'] as const) {
				(storage[bank].image.data as Uint16Array).set(light.values);
				storage[bank].needsUpdate = true;
				banks[bank].decode.value = light.decode;
			}
			// A new LF5 publication retires any correction built against the old one.
			(storage.correction.image.data as Uint16Array).fill(0);
			storage.correction.needsUpdate = true;
			banks.correction.decode.value = 1;
		},
		/** Publish sky plus one diffuse bounce for display; `null` restores direct sky. */
		installDisplay(light: SurfaceLight | null) {
			if (storage === null) return;
			const source = light?.values ?? (storage.direct.image.data as Uint16Array);
			(storage.display.image.data as Uint16Array).set(source);
			storage.display.needsUpdate = true;
			banks.display.decode.value = light?.decode ?? banks.direct.decode.value;
		},
		/** The signed settled direct correction; `null` clears it. */
		installDisplayCorrection(light: SurfaceLight | null) {
			if (storage === null) return;
			const values = storage.correction.image.data as Uint16Array;
			if (light) {
				values.set(light.values);
				banks.correction.decode.value = light.decode;
			} else {
				values.fill(0);
				banks.correction.decode.value = 1;
			}
			storage.correction.needsUpdate = true;
		},
		/** Bytes of one allocated bank (direct, display or correction). */
		bankBytes: () => (storage === null ? 0 : (storage.direct.image.data as Uint16Array).byteLength),
		dispose() {
			objectRanges.clear();
			storage?.meta.dispose();
			storage?.cuts.dispose();
			storage?.direct.dispose();
			storage?.display.dispose();
			storage?.correction.dispose();
			empty.dispose();
		},
	};
}
