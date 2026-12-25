import { describe, expect, it } from 'vitest';
import { probesReader } from '$lib/render/gpu-view/probes-reader';
import type { PackedEntry } from '$lib/render/gpu-view/scene-pack';
import { PROBE, PROBE_ROWS } from '$lib/render/gpu-view/wgsl/probes';
import { createOwnershipCollector, type OwnershipProbe } from '$lib/render/transport/ownership';

const entry = (path: string, kind: string) => ({
	path,
	material: { id: path, surface: { kind } },
});
const entries = [entry('wall', 'opaque'), entry('pane', 'dielectric')] as unknown as PackedEntry[];

/** `.` nothing, `w` wall, `c` wall with caustic light, `p` pane, `?` unknown; the middle first. */
function rowsOf(pixels: readonly string[]): Float32Array {
	const row = {
		'.': [PROBE.nothing, 0, 0, 0],
		w: [PROBE.surface, 0, 0, 2],
		c: [PROBE.surface, 0, 1, 2],
		p: [PROBE.surface, 1, 0, 3],
		'?': [PROBE.uncertain, 0, 0, 0],
	} as const;
	return new Float32Array(pixels.flatMap((p) => [...p].flatMap((k) => row[k as keyof typeof row])));
}

/** The same looks, one by one, as the CPU decides on them. */
function settled(pixels: readonly string[], capped: boolean) {
	const collector = createOwnershipCollector(capped, new Map(), true);
	const probe = (k: string): OwnershipProbe =>
		k === '.'
			? { status: 'nothing' }
			: {
					status: 'surface',
					surfaceId: k === 'p' ? 'pane|pane' : 'wall|wall',
					materialId: k === 'p' ? 'pane' : 'wall',
					opaque: k !== 'p',
					distance: k === 'p' ? 3 : 2,
					caustic: k === 'c',
				};
	pixels.forEach((p, i) => {
		const all = [...p].map(probe);
		collector.add(i, capped ? all : all.slice(1), () => all[0]!);
	});
	return collector.block();
}

describe('probes of the GPU view', () => {
	const pixels = ['.....', 'wwwww', 'ccccc', 'ppppp', 'wcccc', 'cwccc', 'pwwpp', 'pcppc', '.p...'];

	it.each([true, false])('owns what the CPU would own (coarser than the view: %s)', (capped) => {
		const reader = probesReader(entries, new Map(), capped, true);
		// In two parts, as they come back.
		reader.add(0, 4, rowsOf(pixels.slice(0, 4)));
		reader.add(4, 5, rowsOf(pixels.slice(4)));
		expect(reader.uncertain()).toBe(false);
		expect(reader.block()).toEqual(settled(pixels, capped));
		expect(reader.block().owned).toContain(3);
		expect(reader.block().g4Only).toContain(2);
		expect(reader.block().owned).not.toContain(1);
	});

	it('says when it does not know', () => {
		const reader = probesReader(entries, new Map(), false, true);
		reader.add(0, 1, rowsOf(['ppp?p']));
		expect(reader.uncertain()).toBe(true);
		expect(PROBE_ROWS).toBe(5);
		const blank = probesReader(entries, new Map(), false, true);
		blank.add(0, 1, new Float32Array(PROBE_ROWS * 4));
		expect(blank.uncertain()).toBe(true);
	});
});
