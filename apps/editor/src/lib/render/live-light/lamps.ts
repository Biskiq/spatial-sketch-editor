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

/** A change of light: what a lamp of some aim adds to the light that is solved, or takes away. */
export type LampShare = { readonly lamp: LiveLamp; readonly strength: Rgb };

/**
 * What sets the lamps of now apart from those that were solved. A lamp that only grows brighter is
 * one share of its own light; one that moves takes the old light away and brings new.
 */
export function lampShares(
	then: readonly LiveLamp[],
	now: readonly LiveLamp[],
): { readonly before: LampShare[]; readonly after: LampShare[] } {
	const sum = new Map<string, { lamp: LiveLamp; strength: Rgb; solved: boolean }>();
	const add = (lamps: readonly LiveLamp[], sign: number) => {
		for (const lamp of lamps) {
			const own = sum.get(lamp.aim) ?? {
				lamp,
				strength: [0, 0, 0],
				solved: false,
			};
			sum.set(lamp.aim, own);
			own.solved ||= sign < 0;
			for (let c = 0; c < 3; c++) own.strength[c]! += sign * lamp.strength[c]!;
		}
	};
	add(then, -1);
	add(now, 1);
	const before: LampShare[] = [];
	const after: LampShare[] = [];
	for (const { lamp, strength, solved } of sum.values())
		if (strength.some((v) => v !== 0)) (solved ? before : after).push({ lamp, strength });
	return { before, after };
}

/**
 * Whether these changes are ones that the display bank alone can show. The raster picture of an area
 * lamp has no shadows; the solve gives them in a bank of their own, which only it can write.
 */
export function followable(then: readonly LiveLamp[], now: readonly LiveLamp[]): boolean {
	const { before, after } = lampShares(then, now);
	return ![...before, ...after].some(({ lamp }) => lamp.light.kind === 'rect');
}
