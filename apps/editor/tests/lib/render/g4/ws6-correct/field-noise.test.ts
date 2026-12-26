/** WS6 · the noise of the whole field, as the spread of its replicates says it. */
import { BufferAttribute, BufferGeometry, Mesh, MeshLambertMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { ws6FieldOperatorSteps } from '$lib/render/g4/caustic-producer';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { helmert, measureWs6FieldNoiseSteps } from '$lib/render/g4/ws6-field-noise';
import { drainSteps } from '$lib/render/optics/cooperative';
import { opticalWorld } from '../../diffuse/world';

const R = 8;

async function floor() {
	const geometry = new BufferGeometry();
	const at = [[-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1]].flat();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
	geometry.setAttribute(
		'normal',
		new BufferAttribute(new Float32Array(at.map((_, i) => (i % 3 === 1 ? 1 : 0))), 3),
	);
	const world = opticalWorld([new Mesh(geometry, new MeshLambertMaterial({ color: 0xffffff }))]);
	await world.install();
	world.take();
	const built = buildV1ReceiverGeometry({
		scene: world.scene,
		partitionGeneration: 'noise-1',
		coverageRevision: 'coverage',
		contactRevision: 'contact',
		patchSizeM: 0.5,
		cellSizeM: 0.25,
	});
	if (!built.ok) throw new Error(built.message);
	return built.mesh;
}

describe('noise of the reconstructed field', () => {
	it('has contrasts that are orthonormal and see no mean', () => {
		const rows = Array.from({ length: R - 1 }, (_, k) => Array.from({ length: R }, (_, r) => helmert(k, r)));
		for (const [i, a] of rows.entries()) {
			expect(a.reduce((sum, v) => sum + v, 0)).toBeCloseTo(0, 12);
			for (const [j, b] of rows.entries())
				expect(a.reduce((sum, v, r) => sum + v * b[r]!, 0)).toBeCloseTo(i === j ? 1 : 0, 12);
		}
	});

	it('is that of the replicates, each reconstructed alone', async () => {
		const mesh = await floor();
		const sourceIds = ['lamp', 'sky'];
		const roots = { lamp: 4096, sky: 512 };
		const committedBySource = Object.fromEntries(sourceIds.map((id) => [id, Array(R).fill(4096)]));
		const broadSources = new Set(['sky']);
		const made = drainSteps(ws6FieldOperatorSteps({ mesh, committedBySource, sourceIds, broadSources }));
		if (!made.ok) throw new Error(made.message);
		const { operators } = made;
		const { cellIds } = operators.base;
		const areas = new Map(mesh.cells.map((cell) => [cell.cellId, cell.coveredAreaM2]));
		const areasM2 = cellIds.map((id) => areas.get(id)!);
		let state = 7;
		const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
		const sources = sourceIds.map((sourceId) => ({
			sourceId,
			parts: [0, 1].map(() => {
				const own = roots[sourceId as 'lamp' | 'sky'];
				const sums = Float64Array.from({ length: R * cellIds.length * 3 }, () => own * random());
				return { roots: Array<number>(R).fill(own), dimension: 3, sums };
			}),
		}));
		// The present way: smooth every replicate of every source, and take the spread of each cell.
		const smooth = (sourceId: string, r: number, c: number) => {
			const operator = sourceId === 'sky' ? operators.broad! : operators.base;
			const { parts } = sources.find((source) => source.sourceId === sourceId)!;
			const light = cellIds.map((_, i) =>
				parts.reduce((sum, part) => sum + part.sums[(r * cellIds.length + i) * 3 + c]! / part.roots[r]!, 0),
			);
			const lane = drainSteps(
				operator.reconstructLaneSteps({ laneId: 'one', extensiveSums: light.map((v) => 4096 * v), committedRoots: 4096 }),
			);
			if (!lane.ok) throw new Error(lane.reason);
			return lane.values;
		};
		let noise = 0;
		const total = new Float64Array(cellIds.length * 3);
		for (const id of sourceIds)
			for (let c = 0; c < 3; c++) {
				const each = Array.from({ length: R }, (_, r) => smooth(id, r, c));
				for (let i = 0; i < cellIds.length; i++) {
					const mean = each.reduce((sum, values) => sum + values[i]!, 0) / R;
					total[i * 3 + c]! += mean;
					// Two sources of one operator would add up the same way.
					for (const values of each) noise += (areasM2[i]! * (values[i]! - mean) ** 2) / (R * (R - 1));
				}
			}
		const signal = total.reduce((sum, v, k) => sum + areasM2[Math.floor(k / 3)]! * v * v, 0);
		const measured = drainSteps(
			measureWs6FieldNoiseSteps({ operators, broadSources, areasM2, sources, combined: (i, c) => total[i * 3 + c]! }),
		)!;
		expect(measured.relativeRms).toBeCloseTo(Math.sqrt(noise / signal), 9);
		expect(measured).toMatchObject({ target: 0.05, contrasts: R - 1 });
		expect(measured.met).toBe(measured.relativeRms <= 0.05);
		// Without replicates of every part nothing is said.
		const [lamp] = sources;
		const lone = { ...lamp!.parts[0]!, roots: [4096] };
		expect(
			drainSteps(
				measureWs6FieldNoiseSteps({ operators, broadSources, areasM2, sources: [{ sourceId: 'lamp', parts: [lone] }], combined: () => 1 }),
			),
		).toBeNull();
	});
});
