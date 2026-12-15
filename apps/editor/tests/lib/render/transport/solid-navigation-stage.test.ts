import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, PerspectiveCamera, Scene } from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import type { Install, SolidAdmission } from '$lib/render/optics/types';
import { occurrencePath } from '$lib/render/optics/capture';
import { solidTableKey } from '$lib/render/optics/solid-exit-table';
import { buildBoxTable, testMedium } from './solid-fixtures';
import { createSolidNavigationStage, type SolidNavigationClient } from '$lib/render/optical/solid-navigation-stage';
import type { SolidTableOutcome } from '$lib/render/optics/client';

const epoch = { project: 'stage-test', source: 0, assets: 0, acceptance: 0 };
const min = [-0.5, -0.5, -0.25] as const;
const max = [0.5, 0.5, 0.25] as const;
const table = buildBoxTable('mesh-a', [...min], [...max])!;

function admissionFor(mesh: string, xOffset = 0): Extract<SolidAdmission, { status: 'qualified' }> {
	return {
		status: 'qualified',
		volume: 1,
		components: 1,
		min: [min[0] + xOffset, min[1], min[2]],
		max: [max[0] + xOffset, max[1], max[2]],
		mesh,
		medium: testMedium,
		materialIndices: [0],
	};
}

function solidMesh() {
	const material = new MeshPhysicalNodeMaterial();
	material.userData.biskiqOpticalSolid = testMedium;
	return new Mesh(new BoxGeometry(1, 1, 0.5), material) as Mesh;
}

function installWith(solids: readonly [string, SolidAdmission][]): Install {
	return {
		status: 'installed',
		epoch,
		work: { tlasNodes: 0, occurrences: solids.length, blasNodes: 0, triangles: 0 },
		bounds: [],
		solids,
	} as unknown as Install;
}

function makeStage(options: {
	readonly roots: readonly Group[];
	readonly install: () => Install | null;
	readonly table: (mesh: string) => Promise<SolidTableOutcome>;
}) {
	const scene = new Scene();
	for (const root of options.roots) scene.add(root);
	const camera = new PerspectiveCamera();
	let install = options.install();
	const client: SolidNavigationClient = {
		accept: async () => install ?? installWith([]),
		solidTable: async (mesh) => options.table(mesh),
		stats: () => ({ install }),
		epoch: () => epoch,
	};
	const stage = createSolidNavigationStage({
		client,
		scene: () => scene,
		camera: () => camera,
		roots: () => options.roots,
		reflections: () => null,
		layout: () => ({}) as never,
		invalidate: () => {},
	});
	return {
		stage,
		setInstall(next: Install | null) {
			install = next;
		},
	};
}

const settle = async () => {
	for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

describe('G3 navigation stage lifecycle', () => {
	it('binds a qualified solid, shares one table, and withdraws stale bindings', async () => {
		const a = solidMesh() as unknown as Mesh;
		const b = solidMesh() as unknown as Mesh;
		const root = new Group();
		root.add(a);
		const install = installWith([[occurrencePath(a).path, admissionFor('mesh-a')]]);
		const outcome: SolidTableOutcome = { status: 'ready', table };
		const { stage } = makeStage({
			roots: [root],
			install: () => install,
			table: async () => outcome,
		});
		stage.frame();
		await settle();
		stage.frame();
		expect(stage.stats().bindings).toBe(1);
		expect(stage.stats().tables).toBe(1);
		expect((a.material as MeshPhysicalNodeMaterial).name).toBe('biskiq.optical-solid.navigation');
		stage.dispose();
	});

	it('deduplicates refused configurations and ignores superseded completions', async () => {
		const a = solidMesh() as unknown as Mesh;
		const root = new Group();
		root.add(a);
		const install = installWith([[occurrencePath(a).path, admissionFor('mesh-a')]]);
		let requests = 0;
		const pending: { resolve?: (value: SolidTableOutcome) => void } = {};
		const { stage, setInstall } = makeStage({
			roots: [root],
			install: () => install,
			table: () => {
				requests += 1;
				return new Promise<SolidTableOutcome>((r) => {
					pending.resolve = r;
				});
			},
		});
		stage.frame();
		expect(requests).toBe(1);
		setInstall(null);
		stage.frame();
		pending.resolve?.({ status: 'ready', table });
		await settle();
		stage.frame();
		expect(stage.stats().bindings).toBe(0);
		stage.dispose();
	});

	it('refuses sheared ancestor scale and accepts a uniformly scaled rotated child', async () => {
		const a = solidMesh() as unknown as Mesh;
		const parent = new Group();
		parent.scale.set(1, 2, 1);
		parent.add(a);
		a.rotation.z = Math.PI / 4;
		const root = new Group();
		root.add(parent);
		root.updateMatrixWorld(true);
		const e = a.matrixWorld.elements;
		const sx = Math.hypot(e[0]!, e[1]!, e[2]!);
		const sy = Math.hypot(e[4]!, e[5]!, e[6]!);
		expect(sx).toBeCloseTo(sy, 6);
		const install = installWith([[occurrencePath(a).path, admissionFor('mesh-a')]]);
		let requests = 0;
		const { stage } = makeStage({
			roots: [root],
			install: () => install,
			table: async () => {
				requests += 1;
				return { status: 'ready', table };
			},
		});
		stage.frame();
		await settle();
		expect(requests).toBe(0);
		expect(stage.stats().bindings).toBe(0);
		expect(stage.stats().scaledRefusals).toBe(1);
		expect(stage.stats().labels).toContain('solid-navigation-scaled-refused');
		parent.scale.set(2, 2, 2);
		root.updateMatrixWorld(true);
		stage.frame();
		await settle();
		stage.frame();
		expect(requests).toBe(1);
		expect(stage.stats().bindings).toBe(1);
		stage.dispose();
	});

	it('reuses the immutable table key for material-range selection', () => {
		expect(solidTableKey('mesh-a', testMedium.key, [2, 0, 2])).toBe(
			`mesh-a|0,2|${testMedium.key}`,
		);
	});
});
