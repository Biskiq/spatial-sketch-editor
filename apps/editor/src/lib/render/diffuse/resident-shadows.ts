/**
 * G4 C1e · shadow samples that stay on the device that cast them. The host knows where a sample
 * starts and how much light an open way brings, which it works out from the patch and the lamp alone.
 * The device says which ways are open. What the samples of a patch add up to is kept, so an edit
 * costs the aims of patches with a changed way and no others.
 */
import type { OpticalScene } from '../optics/scene';
import type { PatchSet } from './exchange';
import type { DiffuseWork } from './passes';
import { vec3 } from './random';
import {
	FACE_WAYS,
	SHADOW_WAYS,
	type OwnRays,
	type RaySums,
	type ResidentDisplay,
	type ResidentPoint,
	type ResidentRays,
} from './resident-rays';
import { samePatch, type Box } from './retention';
import { shadowPoints } from './shadow-blocks';
import {
	addDirect,
	aimShadow,
	emptyShadow,
	rejectShadow,
	setShadowValue,
	shadowKey,
	shadowWay,
	type ShadowRow,
} from './sources';
import type { DiffuseLight, DiffuseOptions, DiffuseSources, Rgb } from './types';

/** Samples of a patch that the device adds up at a time. */
const SAMPLES_MOST = 256;
/** The length of a ray that ends nowhere. */
const ENDLESS = 1e30;
/** Sums do not know the strength of a lamp, so that a dimmer costs nothing. */
const UNIT: Rgb = [1, 1, 1];

/** Light of a lamp of strength one that a patch receives. */
type Received = {
	readonly sums: RaySums;
	/** With nothing in the air, and with the air of the sources that `air` names. */
	readonly clear: Rgb;
	readonly through: Rgb;
	readonly air: string;
};
export type ResidentLamp = { readonly light: DiffuseLight; readonly received: readonly Received[] };
export type ResidentShadows = {
	/** Of lamps that are far away or points, and of those with a face. */
	readonly rays: { readonly aimed: ResidentRays | null; readonly faces: ResidentRays | null };
	readonly names: readonly string[];
	readonly lamps: ReadonlyMap<string, ResidentLamp>;
	readonly uncertain: number;
};

/** The same lamp, sending out one of each colour. */
export function atUnitStrength(light: DiffuseLight): DiffuseLight {
	return light.kind === 'distant'
		? { ...light, irradiance: [...UNIT] }
		: light.kind === 'rect'
			? { ...light, radiance: [...UNIT] }
			: { ...light, intensity: [...UNIT] };
}

type Aims = {
	/** Every sample as if its way were open, or its value where nothing is to be cast. */
	readonly row: ShadowRow;
	/** Of samples whose way is to be cast: where it leads, how far, and the light it brings. */
	readonly cast: ReadonlyMap<
		number,
		{
			readonly to: readonly [number, number, number];
			readonly length: number;
			readonly weight: number;
		}
	>;
};

function aimsOf(
	scene: OpticalScene,
	patch: PatchSet['patches'][number],
	light: DiffuseLight,
	options: DiffuseOptions,
): Aims {
	const row = emptyShadow(options.shadowRays, light);
	const pointOf = shadowPoints(scene, patch, options);
	const cast = new Map<number, { to: [number, number, number]; length: number; weight: number }>();
	for (let k = 0; k < options.shadowRays; k++) {
		const point = pointOf(k);
		if (!point) {
			rejectShadow(row, k);
			continue;
		}
		const { origin, normal, uv } = point;
		const aim = aimShadow(light, origin, normal, row, k, uv);
		if (!aim) continue;
		const { to, end, weight } = aim;
		const length =
			light.kind === 'distant'
				? ENDLESS
				: Math.hypot(end[0] - origin[0], end[1] - origin[1], end[2] - origin[2]);
		cast.set(k, { to: [to[0], to[1], to[2]], length, weight });
	}
	return { row, cast };
}

export async function residentShadowPhase(args: {
	readonly scene: OpticalScene;
	readonly set: PatchSet;
	readonly previous: { readonly shadows: ResidentShadows; readonly set: PatchSet } | null;
	readonly reused: ReadonlySet<string>;
	readonly boxes: readonly Box[];
	readonly options: DiffuseOptions;
	readonly work: DiffuseWork;
	readonly device: ResidentDisplay;
	readonly lights: readonly DiffuseLight[];
	readonly sources: DiffuseSources;
	readonly h0: Float64Array;
	readonly checkpoint: () => Promise<void>;
}): Promise<ResidentShadows | null> {
	const {
		scene,
		set,
		previous,
		reused,
		boxes,
		options: o,
		work,
		device,
		sources,
		checkpoint,
	} = args;
	if (o.shadowRays > SAMPLES_MOST) return null;
	const names: string[] = [];
	for (const [i, patch] of set.patches.entries()) {
		const old = previous ? samePatch(previous.set, patch, reused) : undefined;
		names.push(old === undefined ? `shadow-${++serial}` : previous!.shadows.names[old]!);
		if (i % 256 === 255) await checkpoint();
	}
	// Lamps that aim alike have the same samples.
	const lamps = new Map(args.lights.map((light) => [shadowKey(light), light]));
	const aims = new Map<string, Aims>();
	const aimsAt = (key: string, i: number, light: DiffuseLight) => {
		let own = aims.get(key);
		if (!own) aims.set(key, (own = aimsOf(scene, set.patches[i]!, light, o)));
		return own;
	};
	const keyOf = (aim: string, i: number) => `${names[i]!}|${aim}`;
	const own = (key: string, i: number, light: DiffuseLight): OwnRays => ({
		count: o.shadowRays,
		rows() {
			const { row, cast } = aimsAt(key, i, light);
			if (light.kind !== 'rect') {
				const rows = new Float32Array(4 * o.shadowRays);
				for (let k = 0; k < o.shadowRays; k++) {
					const there = cast.has(k);
					if (there) rows.set(row.start.subarray(3 * k, 3 * k + 3), 4 * k);
					rows[4 * k + 3] = !there ? -1 : light.kind === 'point' ? 1 : 0;
				}
				return rows;
			}
			const rows = new Float32Array(8 * o.shadowRays);
			for (let k = 0; k < o.shadowRays; k++) {
				const aim = cast.get(k);
				if (!aim) {
					rows[8 * k + 3] = -1;
					continue;
				}
				rows.set(aim.to, 8 * k);
				rows[8 * k + 3] = aim.length;
				rows.set(row.start.subarray(3 * k, 3 * k + 3), 8 * k + 4);
				rows[8 * k + 7] = 1;
			}
			return rows;
		},
		cast(k, counted) {
			const { origin, normal, uv } = shadowPoints(scene, set.patches[i]!, o)(k)!;
			const aim = aimShadow(light, origin, normal, emptyShadow(o.shadowRays, light), k, uv)!;
			const way = shadowWay(scene, light, origin, aim, counted);
			// Whatever changes on the way to the lamp may open it.
			const distance =
				light.kind === 'distant' ? ENDLESS : aimsAt(key, i, light).cast.get(k)!.length;
			if (way.uncertain) return { target: -4, distance, left: null };
			if (!way.open) return { target: way.g4Owned ? -7 : -3, distance, left: null };
			const tinted = way.transmission.some((t) => t !== 1);
			return { target: -1, distance, left: tinted ? way.transmission : null };
		},
	});
	const points = { aimed: [] as ResidentPoint[], faces: [] as ResidentPoint[] };
	for (const [aim, light] of lamps)
		for (const [i, patch] of set.patches.entries()) {
			const key = keyOf(aim, i);
			const origin =
				light.kind === 'distant'
					? light.direction
					: light.kind === 'point'
						? light.position
						: vec3((k) => patch.triangles[k]!);
			points[light.kind === 'rect' ? 'faces' : 'aimed'].push({
				key,
				origin,
				hemisphere: null,
				own: own(key, i, light),
			});
			if (i % 256 === 255) await checkpoint();
		}
	const known = new Map<string, RaySums>();
	const rays: { aimed: ResidentRays | null; faces: ResidentRays | null } = {
		aimed: null,
		faces: null,
	};
	for (const kind of ['aimed', 'faces'] as const) {
		if (!points[kind].length) continue;
		const old = previous?.shadows.rays[kind];
		const followed = await device.follow({
			stride: kind === 'aimed' ? SHADOW_WAYS : FACE_WAYS,
			points: points[kind],
			previous: old ? { rays: old, set: previous!.set } : null,
			set,
			reused,
			boxes,
			checkpoint,
			work: work.shadow,
			onStart() {},
		});
		const sums = await followed?.rays.sums(
			points[kind].map(({ key }) => key),
			undefined,
		);
		if (!followed || !sums) return null;
		rays[kind] = followed.rays;
		work.shadow.recast += followed.recast;
		for (const [key, one] of sums.of) known.set(key, one);
	}

	const { fog, sky } = sources;
	const foggy = !!fog?.length;
	const weather = sky?.field.weather;
	const received = new Map<string, ResidentLamp>();
	let uncertain = 0;
	let since = 0;
	for (const [aim, light] of lamps) {
		const unit = atUnitStrength(light);
		const air = foggy || (weather && light.kind === 'distant') ? sources.key : '';
		const before = previous?.shadows.lamps.get(aim)?.received;
		const list: Received[] = [];
		for (const [i, patch] of set.patches.entries()) {
			if (++since % 64 === 0) await checkpoint();
			const key = keyOf(aim, i);
			const sums = known.get(key)!;
			uncertain += sums.uncertain;
			const old = before && samePatch(previous!.set, patch, reused);
			const was = old === undefined ? undefined : before![old];
			if (was?.sums === sums && was.air === air) {
				list.push(was);
				continue;
			}
			const { row, cast } = aimsAt(key, i, light);
			const tints = new Map(sums.dimmed.map(({ k, left }) => [k, left]));
			for (const [k, { weight }] of cast) {
				const left = tints.get(k);
				const open = left !== undefined || ((sums.open[k >> 5]! >>> (k & 31)) & 1) === 1;
				const [r, g, b] = !open ? [0, 0, 0] : (left ?? UNIT);
				setShadowValue(row, k, weight * r, weight * g, weight * b);
			}
			const sum = (within?: DiffuseSources): Rgb => {
				const out = new Float64Array(3);
				addDirect(row, unit, out, 0, within);
				return [out[0]!, out[1]!, out[2]!];
			};
			const clear = sum();
			list.push({ sums, clear, through: air ? sum(sources) : clear, air });
			// Not needed again, and many.
			aims.delete(key);
		}
		received.set(aim, { light, received: list });
	}
	for (const light of args.lights) {
		const scale =
			light.kind === 'distant'
				? light.irradiance
				: light.kind === 'rect'
					? light.radiance
					: light.intensity;
		for (const [i, { through }] of received.get(shadowKey(light))!.received.entries())
			for (let c = 0; c < 3; c++) args.h0[3 * i + c]! += scale[c]! * through[c]!;
	}
	return { rays, names, lamps: received, uncertain };
}

let serial = 0;
