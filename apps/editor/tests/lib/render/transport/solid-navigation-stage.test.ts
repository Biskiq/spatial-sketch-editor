/**
 * G3 navigation · stage lifecycle witnesses.
 *
 * These tests exercise the production stage against a real Three scene graph
 * and a real exit table. They do not render: they prove admission, sharing,
 * refusal, restoration and the bounded table cache, which are the lifecycle
 * contracts the Stage and detached Preview consumers rely on.
 */
import { describe, expect, it } from 'vitest';
import {
	Box3,
	BoxGeometry,
	Group,
	Mesh,
	PerspectiveCamera,
	Ray,
	Scene,
	Vector3,
} from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import type { Install, SolidAdmission } from '$lib/render/optics/types';
import { occurrencePath } from '$lib/render/optics/capture';
import {
	buildSolidExitTable,
	type SolidExitCast,
	type SolidExitSample,
	type SolidExitTable,
} from '$lib/render/optics/solid-exit-table';
import { solidMedium } from '$lib/render/optical/solid-medium';
import {
	createSolidNavigationStage,
	SOLID_NAVIGATION_TABLE_BUDGET,
	type SolidNavigationClient,
} from '$lib/render/optical/solid-navigation-stage';

type V3 = readonly [number, number, number];

const medium = solidMedium({
	transmittance: [0.9, 0.95, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
});

const epoch = { project: 'stage-test', source: 0, assets: 0, acceptance: 0 };

function boxSamples(min: V3, max: V3, res = 3): SolidExitSample[] {
	const out: SolidExitSample[] = [];
	const add = (point: V3, normal: V3) => out.push({ point, normal, area: 1 });
	for (let i = 0; i < res; i += 1)
		for (let j = 0; j < res; j += 1) {
			const u = (i + 0.5) / res;
			const v = (j + 0.5) / res;
			const x = min[0]! + u * (max[0]! - min[0]!);
			const y = min[1]! + v * (max[1]! - min[1]!);
			const z = min[2]! + v * (max[2]! - min[2]!);
			add([x, y, max[2]!], [0, 0, 1]);
			add([x, y, min[2]!], [0, 0, -1]);
			add([max[0]!, y, z], [1, 0, 0]);
			add([min[0]!, y, z], [-1, 0, 0]);
			add([x, max[1]!, z], [0, 1, 0]);
			add([x, min[1]!, z], [0, -1, 0]);
		}
	return out;
}

function boxCast(min: V3, max: V3): SolidExitCast {
	const box = new Box3(new Vector3(...min), new Vector3(...max));
	const eps = 1e-6;
	return (origin, direction, maxDistance) => {
		const ray = new Ray(new Vector3(...origin), new Vector3(...direction).normalize());
		const point = ray.intersectBox(box, new Vector3());
		if (!point) return null;
		const distance = point.distanceTo(ray.origin);
		if (!(distance > 0) || distance > maxDistance) return null;
		let normal: V3 = [0, 0, 1];
		let triangle = 0;
		if (Math.abs(point.x - min[0]!) < eps) {
			normal = [-1, 0, 0];
			triangle = 1;
		} else if (Math.abs(point.x - max[0]!) < eps) {
			normal = [1, 0, 0];
			triangle = 2;
		} else if (Math.abs(point.y - min[1]!) < eps) {
			normal = [0, -1, 0];
			triangle = 3;
		} else if (Math.abs(point.y - max[1]!) < eps) {
			normal = [0, 1, 0];
			triangle = 4;
		} else if (Math.abs(point.z - min[2]!) < eps) {
			normal = [0, 0, -1];
			triangle = 5;
		}
		return {
			distance,
			point: point.toArray() as V3,
			geometricNormal: normal,
			shadingNormal: normal,
			triangle,
		};
	};
}

function tableFor(mesh: string, min: V3, max: V3): SolidExitTable {
	const table = buildSolidExitTable({
		mesh,
		medium,
		bounds: { min, max },
		samples: boxSamples(min, max),
		cast: boxCast(min, max),
	});
	if (table === null) throw new Error('test table refused');
	return table;
}

function admissionFor(
	mesh: string,
	min: V3,
	max: V3,
): Extract<SolidAdmission, { status: 'qualified' }> {
	return {
		status: 'qualified',
		volume: (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]),
		components: 1,
		min,
		max,
		mesh,
		medium,
		materialIndices: [0],
	};
}

function solidMesh(min: V3, max: V3): Mesh {
	const material = new MeshPhysicalNodeMaterial();
	material.userData.biskiqOpticalSolid = medium;
	return new Mesh(
		new BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]),
		material,
	);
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
	readonly table: (mesh: string) => Promise<SolidExitTable | null>;
	readonly accept?: () => Promise<Install>;
}) {
	const scene = new Scene();
	for (const root of options.roots) scene.add(root);
	const camera = new PerspectiveCamera();
	let install = options.install();
	const client: SolidNavigationClient = {
		accept: options.accept ?? (async () => install ?? installWith([])),
		solidTable: options.table,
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

describe('G3 navigation stage', () => {
	it('binds a qualified solid and shares one table across occurrences', async () => {
		const min: V3 = [-0.5, -0.5, -0.25];
		const max: V3 = [0.5, 0.5, 0.25];
		const table = tableFor('mesh-a', min, max);
		const a = solidMesh(min, max);
		const b = solidMesh(min, max);
		const originalA = a.material;
		const originalB = b.material;
		b.position.x += 2;
		const root = new Group();
		root.add(a, b);
		const admission = admissionFor('mesh-a', min, max);
		const install = installWith([
			[occurrencePath(a).path, admission],
			[
				occurrencePath(b).path,
				admissionFor('mesh-a', [min[0] + 2, min[1], min[2]], [max[0] + 2, max[1], max[2]]),
			],
		]);
		const { stage } = makeStage({
			roots: [root],
			install: () => install,
			table: async () => table,
		});
		stage.frame();
		await settle();
		stage.frame();
		expect(stage.stats().bindings).toBe(2);
		expect(stage.stats().tables).toBe(1);
		expect(stage.stats().patches).toBe(table.patchCount);
		expect((a.material as MeshPhysicalNodeMaterial).name).toBe('biskiq.optical-solid.navigation');
		expect((b.material as MeshPhysicalNodeMaterial).name).toBe('biskiq.optical-solid.navigation');
		expect(stage.stats().labels).toContain('solid-navigation-raster');
		stage.dispose();
		expect(a.material).toBe(originalA);
		expect(b.material).toBe(originalB);
		expect(stage.stats().bindings).toBe(0);
		expect(stage.stats().tables).toBe(0);
	});

	it('refuses nested, deforming and unqualified occurrences', async () => {
		const min: V3 = [-0.5, -0.5, -0.25];
		const max: V3 = [0.5, 0.5, 0.25];
		const table = tableFor('mesh-a', min, max);
		const outer = solidMesh(min, max);
		const inner = solidMesh([-0.25, -0.25, -0.1], [0.25, 0.25, 0.1]);
		const deforming = solidMesh([2, 0, 0], [3, 1, 0.5]);
		deforming.morphTargetInfluences = [0];
		const refused = solidMesh([4, 0, 0], [5, 1, 0.5]);
		const root = new Group();
		root.add(outer, inner, deforming, refused);
		const admission = admissionFor('mesh-a', min, max);
		const install = installWith([
			[occurrencePath(outer).path, admission],
			[occurrencePath(inner).path, admissionFor('mesh-a', [-0.25, -0.25, -0.1], [0.25, 0.25, 0.1])],
			[occurrencePath(deforming).path, admissionFor('mesh-a', [2, 0, 0], [3, 1, 0.5])],
			[occurrencePath(refused).path, { status: 'refused', reason: 'solid-open' }],
		]);
		const { stage } = makeStage({
			roots: [root],
			install: () => install,
			table: async () => table,
		});
		stage.frame();
		await settle();
		stage.frame();
		expect(stage.stats().bindings).toBe(0);
		expect(stage.stats().nestedRefusals).toBeGreaterThan(0);
		expect(stage.stats().deformingRefusals).toBeGreaterThan(0);
		expect(stage.stats().labels).toContain('solid-navigation-nested-refused');
		expect(stage.stats().labels).toContain('solid-navigation-deforming-refused');
		stage.dispose();
	});

	it('keeps the labelled fallback when the table exceeds the residency budget', async () => {
		const min: V3 = [-0.5, -0.5, -0.25];
		const max: V3 = [0.5, 0.5, 0.25];
		const table = { ...tableFor('mesh-a', min, max), bytes: SOLID_NAVIGATION_TABLE_BUDGET + 1 };
		const mesh = solidMesh(min, max);
		const original = mesh.material;
		const root = new Group();
		root.add(mesh);
		const install = installWith([[occurrencePath(mesh).path, admissionFor('mesh-a', min, max)]]);
		const { stage } = makeStage({
			roots: [root],
			install: () => install,
			table: async () => table,
		});
		stage.frame();
		await settle();
		stage.frame();
		expect(stage.stats().bindings).toBe(0);
		expect(stage.stats().budgetRefusals).toBe(1);
		expect(stage.stats().labels).toContain('solid-navigation-budget');
		expect(mesh.material).toBe(original);
		stage.dispose();
	});

	it('accepts the world before binding when the install is not yet settled', async () => {
		const min: V3 = [-0.5, -0.5, -0.25];
		const max: V3 = [0.5, 0.5, 0.25];
		const table = tableFor('mesh-a', min, max);
		const mesh = solidMesh(min, max);
		const root = new Group();
		root.add(mesh);
		const install = installWith([[occurrencePath(mesh).path, admissionFor('mesh-a', min, max)]]);
		let accepts = 0;
		const { stage, setInstall } = makeStage({
			roots: [root],
			install: () => null,
			table: async () => table,
			accept: async () => {
				accepts += 1;
				setInstall(install);
				return install;
			},
		});
		stage.frame();
		await settle();
		expect(accepts).toBe(1);
		stage.frame();
		await settle();
		stage.frame();
		expect(stage.stats().bindings).toBe(1);
		stage.dispose();
	});
});
