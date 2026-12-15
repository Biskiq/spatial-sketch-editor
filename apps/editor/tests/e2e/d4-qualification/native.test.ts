import { describe, expect, it } from 'vitest';
import { BackSide, BoxGeometry, FrontSide, Group, Mesh, MeshLambertMaterial } from 'three';
import type { ObjectDefinition } from '@portfolio/project-model/scene-planning';
import type { RuntimeScene, SceneFormEntity } from '@portfolio/project-model/scene';
import { sceneDrawSubjects } from '$lib/render/scene-draw-subjects';
import { createAssemblyDrawRoots } from '$lib/render/scene-assembly-draw-roots';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { DEFAULT_OPTIONS, type Rgb } from '$lib/render/diffuse/types';
import { opticalWorld } from '../d1-qualification/world';
import {
	baseOptions,
	bayMean,
	boundPlan,
	planStats,
	relativePatchDifference,
} from './harness';

function boxForm(width: number, height: number, depth: number): SceneFormEntity['form'] {
	const hw = width / 2;
	const hd = depth / 2;
	return {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			extent: height,
			holes: [],
			outline: [
				{ key: 1, u: -hw, v: -hd, smooth: false },
				{ key: 2, u: hw, v: -hd, smooth: false },
				{ key: 3, u: hw, v: hd, smooth: false },
				{ key: 4, u: -hw, v: hd, smooth: false },
			],
		},
		scale: [1, 1, 1],
		nextKey: 5,
	};
}

const definition: ObjectDefinition = {
	components: [],
	parameters: [],
	bindings: [],
	repeats: [
		{
			id: 'rep-0',
			name: 'Slat',
			template: {
				rotation: [0, 0, 0],
				leaf: {
					kind: 'form',
					form: boxForm(0.4, 0.8, 0.4),
					materialId: 'wood-oak-veneer',
					castShadow: true,
					receiveShadow: true,
				},
			},
			origin: [0, 0.8, 0],
			axis: 'x',
			spacing: 0.7,
			members: [
				{ id: 'slat-0', suppressed: false },
				{ id: 'slat-1', suppressed: false },
			],
		},
	],
};

const positions: [number, number, number][] = [
	[1.0, 0, 1.0],
	[2.6, 0, 1.0],
	[1.0, 0, 2.6],
	[2.6, 0, 2.6],
];

describe('D4 native S2 definition and repeat path', () => {
	it('groups all placed members by native placement identity and keeps D1 physical results', async () => {
		const scene: RuntimeScene = {
			textures: [],
			materials: [],
			objects: [],
			entities: positions.map((position, i) => ({
				kind: 'assembly',
				id: `assembly-${i}`,
				name: `Assembly ${i}`,
				position,
				rotation: [0, 0, 0],
				definitionId: 'def-1',
				definitionRevision: 'rev-1',
			})),
			objectDefinitions: new Map(positions.map((_, i) => [`assembly-${i}`, definition])),
		};
		const roomMaterial = new MeshLambertMaterial({ side: BackSide });
		roomMaterial.color.setRGB(0.48, 0.48, 0.48);
		const room = new Mesh(new BoxGeometry(4, 3, 4), roomMaterial);
		room.position.set(2, 1.5, 2);
		const container = new Group();
		const drawRoots = createAssemblyDrawRoots(container);
		const material = new MeshLambertMaterial({ side: FrontSide });
		material.color.setRGB(0.72, 0.72, 0.72);
		for (const subject of sceneDrawSubjects(scene)) {
			const component = subject.component!;
			const entity = subject.entity as SceneFormEntity;
			const part = new Group();
			const mesh = new Mesh(new BoxGeometry(0.4, 0.8, 0.4), material);
			// componentForm already applies the template origin and member offset.
			mesh.position.set(entity.position[0], entity.position[1], entity.position[2]);
			part.add(mesh);
			drawRoots.attach(component, part, mesh);
			expect(mesh.userData.sceneRepeatIdentity.definitionKey.length).toBeGreaterThan(0);
			expect(mesh.userData.sceneRepeatIdentity.repeatId).toBe('rep-0');
			expect(mesh.userData.sceneRepeatIdentity.placementId).toBe(component.rootId);
		}
		const world = opticalWorld([room, container]);
		await world.install();
		const sources = {
			sky: null,
			lights: [
				{
					kind: 'point' as const,
					key: 'native-point',
					position: [1.2, 2.3, 1.2] as [number, number, number],
					intensity: [90, 84, 78] as Rgb,
				},
			],
			key: 'native-point',
		};
		const repeatIdentities = [...world.scene.occurrences.values()]
			.map((occurrence) => occurrence.record.repeat)
			.filter((repeat) => repeat !== undefined);
		expect(repeatIdentities).toHaveLength(8);
		expect(new Set(repeatIdentities.map((repeat) => repeat.repeatId))).toEqual(new Set(['rep-0']));
		expect(new Set(repeatIdentities.map((repeat) => repeat.memberId))).toEqual(
			new Set(['slat-0', 'slat-1']),
		);
		expect(new Set(repeatIdentities.map((repeat) => repeat.definitionKey)).size).toBe(1);
		const placementIds = new Set(repeatIdentities.map((repeat) => repeat.placementId));
		expect(placementIds.size).toBe(4);
		expect([...placementIds].every((id) => typeof id === 'string' && id.length > 0)).toBe(true);

		const plan = boundPlan(world, baseOptions({ assemblies: 'shared' }));
		const stats = planStats(plan);
		expect(stats.groups).toBe(1);
		expect(stats.instances).toBe(4);
		expect(stats.promoted).toBe(8);
		expect(stats.excluded).toHaveLength(0);
		const group = plan.groups[0]!;
		expect(group.members).toHaveLength(2);
		expect(group.membersByInstance.size).toBe(4);
		for (const members of group.membersByInstance.values()) expect(members.size).toBe(2);
		expect(stats.localPatchesUnique).toBe(group.localPatches);

		const request = (changes: ReturnType<typeof world.take>) => ({
			reflectance: world.reflectance(),
			sources,
			receivers: [],
			changes,
			gatherRays: 0,
		});
		const options = { ...DEFAULT_OPTIONS, ...baseOptions({ assemblies: 'shared' }) };
		const shared = (await new DiffuseEngine(options).update(
			world.scene,
			request(world.take()),
		)) as DiffuseResult;
		const off = (await new DiffuseEngine(
			{ ...DEFAULT_OPTIONS, ...baseOptions({ assemblies: 'off' }) },
		).update(world.scene, request([]))) as DiffuseResult;
		const b = shared.work.assembly!;
		expect(b.arm).toBe('shared');
		expect(b.accepted).toBe(true);
		expect(b.fallbackReason).toBeNull();
		expect(b.promoted).toBe(8);
		expect(b.instances).toBe(4);
		expect(b.groups).toBe(1);
		expect(b.members).toBe(2);
		expect(b.tableMisses).toBe(1);
		expect(b.prototypeRays).toBeGreaterThan(0);
		expect(b.certificate?.kind).toBe('d1-physical');
		expect(b.certificate?.residual).toBe(shared.solve.residual);
		expect(b.certificate?.bound).toBe(shared.solve.bound);
		expect(shared.status).toBe('converged');
		expect(shared.labels).not.toContain('assembly-fallback');
		expect(shared.labels).not.toContain('assembly-boundary');
		expect(off.work.assembly).toBeNull();
		expect(relativePatchDifference(shared, off)).toBeLessThan(0.15);
		const memberPaths = [...group.eligible];
		expect(memberPaths.length).toBe(8);
		const means = memberPaths.map((path) => bayMean(shared, path));
		expect(means.every((mean) => mean.every(Number.isFinite) && mean.some((v) => v > 0))).toBe(
			true,
		);
		expect(new Set(means.map((m) => m[0].toFixed(4))).size).toBeGreaterThan(1);
	}, 120000);
});
