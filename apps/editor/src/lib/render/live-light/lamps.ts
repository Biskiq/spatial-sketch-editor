/** Lamps as the live light reads them: where each one is, apart from how strong it is. */
import type { DiffuseLight, Rgb } from '../diffuse/types';
import { radiometry, shadowKey } from '../diffuse/sources';
import { LAMP } from './wgsl';

export type LiveLamp = {
	readonly key: string;
	/** What decides which points see it; two lamps with one aim light a World alike. */
	readonly aim: string;
	readonly strength: Rgb;
	readonly light: DiffuseLight;
};

/** The lamps of a World, or why their light cannot be followed. */
export function liveLamps(lights: readonly DiffuseLight[]): LiveLamp[] | string {
	const lamps: LiveLamp[] = [];
	for (const light of lights) {
		if (light.kind === 'point' && light.profile) return 'profiled-lamp';
		lamps.push({
			key: light.key,
			aim: shadowKey(light),
			strength: radiometry(light),
			light,
		});
	}
	return lamps;
}

/** Writes a lamp behind the first four words of the uniforms of `look`. */
export function packLamp({ light }: LiveLamp, words: Uint32Array): void {
	const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
	words.fill(0, 4, 20);
	words[4] = LAMP[light.kind];
	words[5] = (light.kind === 'distant' ? true : light.shadow !== false) ? 1 : 0;
	if (light.kind === 'distant') floats.set(light.direction, 8);
	else if (light.kind === 'rect') {
		const { center, u, v } = light.emitter;
		floats.set(center, 8);
		floats.set(u, 12);
		floats.set(v, 16);
	} else {
		floats.set([light.decay ?? 2, light.range ?? 0, ...light.position], 6);
		if (light.cone) {
			const { axis, cosOuter, cosInner } = light.cone;
			floats.set([...axis, cosOuter, 1, cosInner], 12);
		}
	}
}

/** Lamps that see the same points, and how strong they are together. */
export type LampGroup = { readonly lamp: LiveLamp; readonly strength: Rgb };

export function lampGroups(lamps: readonly LiveLamp[]): Map<string, LampGroup> {
	const groups = new Map<string, { lamp: LiveLamp; strength: [number, number, number] }>();
	for (const lamp of lamps) {
		const own = groups.get(lamp.aim) ?? { lamp, strength: [0, 0, 0] };
		groups.set(lamp.aim, own);
		for (let c = 0; c < 3; c++) own.strength[c]! += lamp.strength[c]!;
	}
	return groups;
}

/**
 * Whether the display bank alone can show these lamps instead of those that were solved. The raster
 * picture of an area lamp has no shadows; the solve gives them in a bank of their own, which only it
 * can write.
 */
export function followable(then: readonly LiveLamp[], now: readonly LiveLamp[]): boolean {
	const areas = (lamps: readonly LiveLamp[]) =>
		JSON.stringify(
			[...lampGroups(lamps)].flatMap(([aim, { lamp, strength }]) =>
				lamp.light.kind === 'rect' ? [[aim, strength]] : [],
			),
		);
	return areas(then) === areas(now);
}
