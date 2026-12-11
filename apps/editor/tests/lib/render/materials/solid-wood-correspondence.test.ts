/**
 * C1 · F1/R2 — S1 construction correspondence for solid wood.
 *
 * Straight, rotated and curved Walls, plan/elevation/segment Forms, revisions,
 * refusal of undefined orientation, and lazy cached geometry scans.
 */
import { describe, expect, it } from 'vitest';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	wallCubicChain,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry, deriveChainSpans, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { surfaceKey } from '@portfolio/layout-core/plan';
import { DEFAULT_SOLID_WOOD_RECIPE, recipeHash, type MaterialFrameBinding } from '@portfolio/project-model/materials';
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';
import { RESOURCE_UNIT_FORMAT_VERSION, SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { layoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import { layoutWallAnswer } from '$lib/render/correspondence/layout-surface-answers';
import { resolveSceneSurfaceLook } from '$lib/render/layout/scene-surface-look';
import { describeSceneRender, type SceneFormSupport } from '$lib/render/scene-render-description';
import type { SolidWoodMaterialPlan } from '$lib/render/resources/material-descriptor';

type V3 = readonly [number, number, number];

function forwardBasis(plan: SolidWoodMaterialPlan): { radial: V3; tangential: V3; fibre: V3 } {
	// invBasis is column-major M⁻¹; rows of M⁻¹ are its columns here. Invert by cofactors.
	const m = plan.invBasis;
	const r0: V3 = [m[0], m[3], m[6]];
	const r1: V3 = [m[1], m[4], m[7]];
	const r2: V3 = [m[2], m[5], m[8]];
	const cr = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
	const det = r0[0] * cr(r1, r2)[0] + r0[1] * cr(r1, r2)[1] + r0[2] * cr(r1, r2)[2];
	const sc = (v: V3): V3 => [v[0] / det, v[1] / det, v[2] / det];
	return { radial: sc(cr(r1, r2)), tangential: sc(cr(r2, r0)), fibre: sc(cr(r0, r1)) };
}

const unit = (v: V3): V3 => {
	const l = Math.hypot(v[0], v[1], v[2]);
	return [v[0] / l, v[1] / l, v[2] / l];
};
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The construction datum: plan origin minus the recipe's stock pith offset in the resolved basis. */
function datumOf(plan: SolidWoodMaterialPlan): V3 {
	const b = forwardBasis(plan);
	const o = DEFAULT_SOLID_WOOD_RECIPE.stockFrame.originMeters;
	const r = unit(b.radial);
	const t = unit(b.tangential);
	const f = unit(b.fibre);
	return [
		plan.originMeters[0] - (r[0] * o[0] + t[0] * o[1] + f[0] * o[2]),
		plan.originMeters[1] - (r[1] * o[0] + t[1] * o[1] + f[1] * o[2]),
		plan.originMeters[2] - (r[2] * o[0] + t[2] * o[1] + f[2] * o[2]),
	];
}

function straightWall(id: string, a: Readonly<LayoutVec2>, b: Readonly<LayoutVec2>) {
	const doc = createEmptyWallFirstLayoutDocument();
	doc.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
	doc.junctions = [
		{ id: 'j-a', point: [a[0], a[1]] },
		{ id: 'j-b', point: [b[0], b[1]] },
	];
	doc.walls = [
		{
			id,
			levelId: 'floor',
			startJunctionId: 'j-a',
			endJunctionId: 'j-b',
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' },
			centerline: { kind: 'line' },
		} as LayoutWall,
	];
	return compileWallFirstLayoutGeometry(doc).geometry;
}

function curvedWall(id: string, shift: LayoutVec2 = [0, 0]) {
	const doc = createEmptyWallFirstLayoutDocument();
	doc.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
	const a: LayoutVec2 = [shift[0], shift[1]];
	const b: LayoutVec2 = [6 + shift[0], shift[1]];
	const mid: LayoutVec2 = [3 + shift[0], 1.8 + shift[1]];
	doc.junctions = [
		{ id: 'j-a', point: a },
		{ id: 'j-b', point: b },
	];
	doc.walls = [
		{
			id,
			levelId: 'floor',
			startJunctionId: 'j-a',
			endJunctionId: 'j-b',
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' },
			centerline: wallCubicChain([{ id: 'k-1', point: mid }], deriveChainSpans([a, mid, b])),
		} as LayoutWall,
	];
	return compileWallFirstLayoutGeometry(doc).geometry;
}

async function sceneWith(
	surface: { kind: 'wall-side'; wallId: string; side: 'left' | 'right' },
	materialFrame: MaterialFrameBinding | undefined,
): Promise<RuntimeScene> {
	const hash = await recipeHash(DEFAULT_SOLID_WOOD_RECIPE);
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		materials: [{ id: 'fin-wood', name: 'Walnut', base: { material: hash } }],
		textures: [],
		entities: [],
		surfaceFinishes: [
			{ surface, finish: { materialInstanceId: 'fin-wood' }, ...(materialFrame ? { materialFrame } : {}) },
		],
		materialIndex: {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
			definitionImages: new Map([[hash, []]]),
		},
	} as unknown as RuntimeScene;
}

const formSupport: SceneFormSupport = {
	evaluate: (form) => {
		const mesh = evaluateFormMesh(form);
		return mesh === null
			? null
			: {
					evaluationKey: JSON.stringify(form),
					mesh,
					plane: form.generator.kind === 'revolve' ? 'plan' : form.generator.plane,
				};
	},
};

function formEntity(
	id: string,
	outline: readonly { key: number; u: number; v: number; smooth: boolean }[],
	materialFrame: MaterialFrameBinding | undefined,
	options: {
		plane?: 'plan' | 'elevation';
		extent?: number;
		scale?: readonly [number, number, number];
		holes?: unknown[];
		materialInstanceId?: string;
		rotation?: readonly [number, number, number];
	} = {},
): SceneEntity {
	return {
		kind: 'form',
		id,
		name: id,
		position: [0, 0, 0],
		rotation: options.rotation ?? [0, 0, 0],
		materialId: 'wood-walnut',
		...(options.materialInstanceId === null ? {} : { materialInstanceId: options.materialInstanceId ?? 'fin-wood' }),
		...(materialFrame ? { materialFrame } : {}),
		castShadow: true,
		receiveShadow: true,
		form: {
			generator: {
				kind: 'extrude',
				plane: options.plane ?? 'plan',
				extent: options.extent ?? 0.4,
				outline,
				holes: options.holes ?? [],
			},
			scale: options.scale ?? [1, 1, 1],
			nextKey: 100,
		},
	} as unknown as SceneEntity;
}

async function formScene(entities: SceneEntity[], extraMaterials: unknown[] = []): Promise<RuntimeScene> {
	const hash = await recipeHash(DEFAULT_SOLID_WOOD_RECIPE);
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		materials: [{ id: 'fin-wood', name: 'Walnut', base: { material: hash } }, ...extraMaterials],
		textures: [],
		entities,
		materialIndex: {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
			definitionImages: new Map([[hash, []]]),
		},
	} as unknown as RuntimeScene;
}

const rect = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.8, v: 0, smooth: false },
	{ key: 3, u: 0.8, v: 0.4, smooth: false },
	{ key: 4, u: 0, v: 0.4, smooth: false },
];
// Rotated (non axis-aligned) quadrilateral: segment 1→2 runs along (cos 30°, sin 30°).
const c30 = Math.cos(Math.PI / 6);
const s30 = Math.sin(Math.PI / 6);
const rotatedQuad = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.8 * c30, v: 0.8 * s30, smooth: false },
	{ key: 3, u: 0.8 * c30 - 0.4 * s30, v: 0.8 * s30 + 0.4 * c30, smooth: false },
	{ key: 4, u: -0.4 * s30, v: 0.4 * c30, smooth: false },
];

describe('C1 · F1 S1 correspondence for solid wood', () => {
	it.each([
		['axis', [0, 0], [4, 0]],
		['45°', [0, 0], [4, 4]],
		['120°', [1, 2], [-1, 2 + 2 * Math.sqrt(3)]],
	] as const)('straight Wall (%s): chainage fibre, vertical radial, datum anchored to the Wall', async (_n, a, b) => {
		const geometry = straightWall('w', a, b);
		const surface = { kind: 'wall-side' as const, wallId: 'w', side: 'left' as const };
		const look = resolveSceneSurfaceLook(
			await sceneWith(surface, { mode: 'construction-axis', axis: 'chainage' }),
			surface,
			undefined,
			undefined,
			geometry,
		)!;
		const plan = look.material.solidWood!;
		expect(plan.orientationStatus).toBe('defined');
		expect(plan.coordinateMode).toBe('euclidean');
		const basis = forwardBasis(plan);
		const fibre = unit(basis.fibre);
		expect(Math.abs(fibre[1])).toBeLessThan(1e-9);
		const run = unit([b[0] - a[0], 0, b[1] - a[1]]);
		// Plan Y may map to ±Z: compare in the horizontal plane up to that sign.
		expect(Math.abs(Math.abs(fibre[0]) - Math.abs(run[0]))).toBeLessThan(1e-9);
		expect(Math.abs(unit(basis.radial)[1])).toBeCloseTo(1, 9);

		// The datum is the chart's (chainage 0, height 0) point: S1 maps it back to intrinsic 0.
		const chart = layoutWallChart(geometry, 'w');
		if ('kind' in chart) throw new Error('chart refused');
		const roleKey = surfaceKey(surface);
		let checked = 0;
		for (let tri = 0; tri < chart.triangles.length; tri += 1) {
			const role = chart.triangles[tri]!;
			if (role.kind !== 'persistent' || role.roleKey !== roleKey) continue;
			const ans = layoutWallAnswer(chart, tri, [1 / 3, 1 / 3, 1 / 3]);
			if (ans.kind !== 'persistent') continue;
			const datum = datumOf(plan);
			const rel: V3 = [ans.position[0] - datum[0], ans.position[1] - datum[1], ans.position[2] - datum[2]];
			const a0 = Math.hypot(...(ans.dPda as unknown as [number, number, number]));
			const b0 = Math.hypot(...(ans.dPdb as unknown as [number, number, number]));
			expect(dot(rel, unit(ans.dPda as V3)) / a0).toBeCloseTo(ans.intrinsic[0], 6);
			expect(dot(rel, unit(ans.dPdb as V3)) / b0).toBeCloseTo(ans.intrinsic[1], 6);
			checked += 1;
		}
		expect(checked).toBeGreaterThan(0);
	});

	it('Wall datum follows the Wall through a translation revision (pith rides with the construction)', async () => {
		const surface = { kind: 'wall-side' as const, wallId: 'w', side: 'left' as const };
		const binding: MaterialFrameBinding = { mode: 'construction-axis', axis: 'chainage' };
		const before = resolveSceneSurfaceLook(await sceneWith(surface, binding), surface, undefined, undefined, straightWall('w', [0, 0], [4, 1]))!;
		const after = resolveSceneSurfaceLook(await sceneWith(surface, binding), surface, undefined, undefined, straightWall('w', [5, 3], [9, 4]))!;
		const p0 = before.material.solidWood!;
		const p1 = after.material.solidWood!;
		p1.invBasis.forEach((v, i) => expect(v).toBeCloseTo(p0.invBasis[i]!, 12));
		const d: V3 = [p1.originMeters[0] - p0.originMeters[0], p1.originMeters[1] - p0.originMeters[1], p1.originMeters[2] - p0.originMeters[2]];
		expect(d[1]).toBeCloseTo(0, 9);
		expect(Math.hypot(d[0], d[2])).toBeCloseTo(Math.hypot(5, 3), 6);
	});

	it('curved Wall: production mesh UVs are the S1 intrinsic chart, so wall-development reads S1 coordinates', () => {
		const geometry = curvedWall('wc');
		const chart = layoutWallChart(geometry, 'wc');
		if ('kind' in chart) throw new Error('chart refused');
		const surface = { kind: 'wall-side' as const, wallId: 'wc', side: 'left' as const };
		const roleKey = surfaceKey(surface);
		let maxErr = 0;
		let corners = 0;
		const weights: readonly (readonly [number, number, number])[] = [
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 1],
		];
		for (let tri = 0; tri < chart.triangles.length; tri += 1) {
			const role = chart.triangles[tri]!;
			if (role.kind !== 'persistent' || role.roleKey !== roleKey) continue;
			for (let k = 0; k < 3; k += 1) {
				const ans = layoutWallAnswer(chart, tri, weights[k]!);
				if (ans.kind !== 'persistent') continue;
				const vertex = chart.mesh.indices[tri * 3 + k]!;
				const u = chart.mesh.uvs[vertex * 2]!;
				const v = chart.mesh.uvs[vertex * 2 + 1]!;
				maxErr = Math.max(maxErr, Math.abs(u - ans.intrinsic[0]), Math.abs(v - ans.intrinsic[1]));
				corners += 1;
			}
		}
		expect(corners).toBeGreaterThan(30);
		// Float32 attribute storage of metre values on a ~6 m wall.
		expect(maxErr).toBeLessThan(2e-6);
	});

	it('curved Wall: chainage/height develop; rigid stock stays Euclidean; unsupported axes refuse', async () => {
		const geometry = curvedWall('wc');
		const surface = { kind: 'wall-side' as const, wallId: 'wc', side: 'left' as const };
		const resolve = async (frame: MaterialFrameBinding | undefined) =>
			resolveSceneSurfaceLook(await sceneWith(surface, frame), surface, undefined, undefined, geometry)!;

		const dev = await resolve({ mode: 'construction-axis', axis: 'chainage' });
		expect(dev.material.solidWood!.coordinateMode).toBe('wall-development');
		// The developed chart's own origin (chainage 0, height 0) is the datum.
		datumOf(dev.material.solidWood!).forEach((v) => expect(v).toBeCloseTo(0, 12));
		const devHeight = await resolve({ mode: 'construction-axis', axis: 'height' });
		expect(devHeight.material.solidWood!.coordinateMode).toBe('wall-development');

		for (const frame of [
			undefined,
			{ mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0.3, 0] } as MaterialFrameBinding,
		]) {
			const rigid = await resolve(frame);
			expect(rigid.material.solidWood!.coordinateMode).toBe('euclidean');
			expect(rigid.material.solidWood!.orientationStatus).toBe('defined');
		}

		for (const axis of ['extrusion', 'segment', 'turning'] as const) {
			const refused = await resolve({ mode: 'construction-axis', axis });
			expect(refused.material.solidWood).toBeUndefined();
			expect(refused.issues.map((i) => i.code)).toContain('undefined-construction-axis');
		}
	});

	it('Forms: extrusion fibre in plan and elevation, invariant to authored extent and outline order', async () => {
		const binding: MaterialFrameBinding = { mode: 'construction-axis', axis: 'extrusion' };
		const reversed = [...rect.slice(2), ...rect.slice(0, 2)];
		const desc = describeSceneRender(
			await formScene([
				formEntity('plan', rect, binding),
				formEntity('plan-rev', reversed, binding),
				formEntity('plan-tall', rect, binding, { extent: 1.3 }),
				formEntity('elev', rect, binding, { plane: 'elevation' }),
			]),
			formSupport,
		);
		const plan = (id: string) => desc.items.find((i) => i.id === id)!.material.solidWood!;
		expect(unit(forwardBasis(plan('plan')).fibre)).toEqual([0, 1, 0]);
		expect(Math.abs(unit(forwardBasis(plan('elev')).fibre)[2])).toBeCloseTo(1, 12);
		for (const id of ['plan-rev', 'plan-tall']) {
			plan(id).invBasis.forEach((v, i) => expect(v).toBeCloseTo(plan('plan').invBasis[i]!, 12));
			plan(id).originMeters.forEach((v, i) => expect(v).toBeCloseTo(plan('plan').originMeters[i]!, 12));
		}
	});

	it('Forms: segment axis needs a keyed straight segment and never reads triangle order', async () => {
		const seg = (segmentKey?: number): MaterialFrameBinding =>
			({ mode: 'construction-axis', axis: 'segment', ...(segmentKey === undefined ? {} : { segmentKey }) }) as MaterialFrameBinding;
		const smooth = rotatedQuad.map((p) => (p.key === 2 ? { ...p, smooth: true } : p));
		const desc = describeSceneRender(
			await formScene([
				formEntity('k1', rotatedQuad, seg(1)),
				formEntity('k1-rotated-start', [...rotatedQuad.slice(2), ...rotatedQuad.slice(0, 2)], seg(1)),
				formEntity('k2', rotatedQuad, seg(2)),
				formEntity('nokey', rotatedQuad, seg()),
				formEntity('missing', rotatedQuad, seg(99)),
				formEntity('curved', smooth, seg(1)),
			]),
			formSupport,
		);
		const item = (id: string) => desc.items.find((i) => i.id === id)!;
		const f1 = unit(forwardBasis(item('k1').material.solidWood!).fibre);
		const f2 = unit(forwardBasis(item('k2').material.solidWood!).fibre);
		// The key names the segment; an outline that starts elsewhere agrees exactly.
		item('k1-rotated-start').material.solidWood!.invBasis.forEach((v, i) =>
			expect(v).toBeCloseTo(item('k1').material.solidWood!.invBasis[i]!, 12),
		);
		expect(Math.abs(f1[1])).toBeLessThan(1e-9);
		expect(Math.abs(dot(f1, f2))).toBeLessThan(1e-6);
		// Segment 1→2 runs at 30° in the plan profile.
		expect(Math.abs(Math.abs(f1[0]) - c30)).toBeLessThan(1e-6);
		expect(item('k1').material.solidWood!.orientationStatus).toBe('defined');
		for (const id of ['nokey', 'missing', 'curved']) {
			expect(item(id).material.solidWood, id).toBeUndefined();
		}
	});

	it('Forms: bevel box only for an axis-aligned rectangle without holes; it tracks extent revisions', async () => {
		const binding: MaterialFrameBinding = { mode: 'family-default' };
		const desc = describeSceneRender(
			await formScene([
				formEntity('rect', rect, binding),
				formEntity('rect-tall', rect, binding, { extent: 1.1 }),
				formEntity('rect-scaled', rect, binding, { scale: [1.3, 1, 0.85] }),
				formEntity('rotated', rotatedQuad, binding),
				formEntity('smooth', rect.map((p) => (p.key === 3 ? { ...p, smooth: true } : p)), binding),
			]),
			formSupport,
		);
		const shape = (id: string) => desc.items.find((i) => i.id === id)!.material.solidWood!.bevelShape;
		const box = shape('rect');
		expect(box?.kind).toBe('box');
		const tall = shape('rect-tall');
		expect(tall?.kind).toBe('box');
		if (box?.kind !== 'box' || tall?.kind !== 'box') throw new Error('expected boxes');
		expect(tall.halfExtents[1]).toBeCloseTo(0.55, 9);
		expect(box.halfExtents[1]).toBeCloseTo(0.2, 9);
		const scaled = shape('rect-scaled');
		if (scaled?.kind !== 'box') throw new Error('expected scaled box');
		expect(scaled.halfExtents[0]).toBeCloseTo(0.4 * 1.3, 9);
		expect(shape('rotated')).toBeUndefined();
		expect(shape('smooth')).toBeUndefined();
	});
});

describe('C1 · R2 lazy and cached solid-wood geometry scans', () => {
	it('never scans Form or Wall geometry for non-wood Finishes and scans once per immutable geometry', async () => {
		const counts = new Map<string, number>();
		const previous = setWorkObserver({
			span() {},
			count(name, amount) {
				counts.set(name, (counts.get(name) ?? 0) + amount);
			},
		});
		try {
			const plain = { id: 'fin-plain', name: 'Plain', base: { catalogue: 'paper-aged' } };
			const nonWood = await formScene(
				[
					formEntity('a', rect, undefined, { materialInstanceId: 'fin-plain' }),
					formEntity('b', rotatedQuad, undefined, { materialInstanceId: 'fin-plain' }),
				],
				[plain],
			);
			describeSceneRender(nonWood, formSupport);
			expect(counts.get('material:solid-wood-form-scan') ?? 0).toBe(0);

			const geometry = straightWall('w-r2', [0.37, 0], [4.11, 0.5]);
			const surface = { kind: 'wall-side' as const, wallId: 'w-r2', side: 'left' as const };
			const plainWall = {
				...(await sceneWith(surface, undefined)),
				materials: [plain],
				surfaceFinishes: [{ surface, finish: { materialInstanceId: 'fin-plain' } }],
			} as unknown as RuntimeScene;
			resolveSceneSurfaceLook(plainWall, surface, undefined, undefined, geometry);
			expect(counts.get('material:solid-wood-wall-scan') ?? 0).toBe(0);

			const wood = await sceneWith(surface, { mode: 'construction-axis', axis: 'chainage' });
			resolveSceneSurfaceLook(wood, surface, undefined, undefined, geometry);
			resolveSceneSurfaceLook(wood, surface, undefined, undefined, geometry);
			expect(counts.get('material:solid-wood-wall-scan')).toBe(1);

			// A fresh outline: Form evaluation is memoized by content across tests.
			const fresh = rect.map((p) => ({ ...p, u: p.u * 1.07 }));
			const evaluated = evaluateFormMesh((formEntity('x', fresh, undefined) as unknown as { form: never }).form)!;
			const support: SceneFormSupport = {
				evaluate: () => ({ evaluationKey: 'fixed', mesh: evaluated, plane: 'plan' }),
			};
			describeSceneRender(await formScene([formEntity('w1', rect, undefined)]), support);
			describeSceneRender(await formScene([formEntity('w1', rect, undefined), formEntity('w2', rect, undefined)]), support);
			expect(counts.get('material:solid-wood-form-scan')).toBe(1);
		} finally {
			setWorkObserver(previous);
		}
	});
});
