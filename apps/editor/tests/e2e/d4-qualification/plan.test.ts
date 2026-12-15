import { describe, expect, it } from 'vitest';
import { baseOptions, boundPlan, install, planStats, positions4 } from './harness';

describe('D4 assembly plan eligibility', () => {
	it('forms one rigid congruent group with stable local frames', async () => {
		const { world, installWork } = await install({ bays: positions4.map((position) => ({ position })) });
		expect(installWork.occurrenceRecords).toBe(5);
		expect(installWork.meshInstalls).toBe(2);
		const plan = boundPlan(world, baseOptions({ assemblies: 'boundary' }));
		const stats = planStats(plan);
		expect(stats.groups).toBe(1);
		expect(stats.promoted).toBe(4);
		expect(stats.localPatches).toBe(24);
		expect(stats.localPatchesUnique).toBe(6);
		expect(stats.excluded).toHaveLength(0);
		expect(plan.duplicateLocalPatches).toBe(18);
		const group = plan.groups[0]!;
		expect(group.map.get(group.eligible[0]!)?.length).toBe(6);
	});

	it('keeps colours in the same response group and shares the optical geometry key', async () => {
		const colors: [number, number, number][] = [
			[0.8, 0.2, 0.1],
			[0.1, 0.8, 0.2],
			[0.2, 0.1, 0.8],
			[0.7, 0.7, 0.2],
		];
		const { world } = await install({ bays: positions4.map((position, i) => ({ position, color: colors[i]! })) });
		const plan = boundPlan(world, baseOptions({ assemblies: 'boundary' }));
		const stats = planStats(plan);
		expect(stats.groups).toBe(1);
		expect(stats.promoted).toBe(4);
		expect(stats.localPatchesUnique).toBe(6);
		expect(plan.groups[0]!.opticsKey.length).toBeGreaterThan(0);
		expect(plan.groups[0]!.occurrences).toHaveLength(4);
	});

	it('promotes rotated occurrences with the same local frame map', async () => {
		const rotations = [0, 0.4, -0.7, 1.1];
		const { world } = await install({
			bays: positions4.map((position, i) => ({ position, rotationY: rotations[i]! })),
		});
		const plan = boundPlan(world, baseOptions({ assemblies: 'boundary' }));
		const stats = planStats(plan);
		expect(stats.groups).toBe(1);
		expect(stats.promoted).toBe(4);
		expect(stats.localPatches).toBe(24);
		expect(stats.localPatchesUnique).toBe(6);
	});

	it('excludes the intersecting occurrence only for shelf and shaft cages', async () => {
		const shelf = await install({
			bays: positions4.map((position) => ({ position })),
			shelf: { center: [0.65, 1.4, 0.8], size: [0.5, 0.3, 0.5] },
		});
		const shelfPlan = boundPlan(shelf.world, baseOptions({ assemblies: 'boundary' }));
		const shelfStats = planStats(shelfPlan);
		expect(shelfStats.promoted).toBe(3);
		expect(shelfStats.excluded).toHaveLength(1);
		expect(shelfStats.excluded[0]![1]).toMatch(/^cage-intersected/);

		const shaft = await install({
			bays: positions4.map((position) => ({ position })),
			extraBoxes: [{ id: 'shaft', center: [0.76, 1.4, 1.18], size: [0.06, 1.8, 0.06], color: 0.25 }],
		});
		const shaftPlan = boundPlan(shaft.world, baseOptions({ assemblies: 'boundary' }));
		const shaftStats = planStats(shaftPlan);
		expect(shaftStats.promoted).toBe(3);
		expect(shaftStats.excluded).toHaveLength(1);
		expect(shaftStats.excluded[0]![1]).toMatch(/^cage-intersected/);
	});

	it('excludes a member with an internal light source', async () => {
		const { world } = await install({
			bays: positions4.map((position) => ({ position })),
			extraLights: [{ position: [1.1, 1.61, 1.1], intensity: [40, 40, 40] }],
		});
		const light: [number, number, number] = [1.1, 1.61, 1.1];
		const plan = boundPlan(world, baseOptions({ assemblies: 'boundary' }), {
			hasInternalSource: (box) =>
				box.min.every((v, axis) => light[axis]! >= v) && box.max.every((v, axis) => light[axis]! <= v),
		});
		const stats = planStats(plan);
		expect(stats.promoted).toBe(3);
		expect(stats.excluded.some(([, reason]) => reason.startsWith('internal-source'))).toBe(true);
	});

	it('excludes a non-rigid scaled member as non-rigid-transform', async () => {
		const bays = positions4.map((position, i) => ({
			position,
			...(i === 0 ? { scale: [1, 1, 1.4] as [number, number, number] } : {}),
		}));
		const { world } = await install({ bays });
		const plan = boundPlan(world, baseOptions({ assemblies: 'boundary' }));
		const stats = planStats(plan);
		expect(stats.promoted).toBe(3);
		expect(stats.excluded.some(([, reason]) => reason.startsWith('non-rigid'))).toBe(true);
	});

	it('splits modified member content into separate groups and respects thresholds', async () => {
		const bays = positions4.map((position, i) => ({
			position,
			...(i === 0 ? { size: [0.7, 0.4, 0.3] as [number, number, number] } : {}),
		}));
		const { world } = await install({ bays });
		const plan = boundPlan(world, baseOptions({ assemblies: 'boundary' }));
		const stats = planStats(plan);
		expect(stats.groups).toBe(2);
		expect(stats.promoted).toBe(4);
		const auto = boundPlan(world, baseOptions({ assemblies: 'auto' }));
		const autoStats = planStats(auto);
		expect(autoStats.promoted).toBe(0);
		expect(autoStats.excluded.filter(([, reason]) => reason.startsWith('below-promotion-threshold'))).toHaveLength(4);
	});

	it('auto mode promotes only groups at or above minInstances', async () => {
		const { world } = await install({ bays: positions4.map((position) => ({ position })) });
		expect(planStats(boundPlan(world, baseOptions({ assemblies: 'auto', assemblyMinInstances: 5 }))).promoted).toBe(0);
		const auto = boundPlan(world, baseOptions({ assemblies: 'auto' }));
		expect(planStats(auto).promoted).toBe(4);
	});
});
