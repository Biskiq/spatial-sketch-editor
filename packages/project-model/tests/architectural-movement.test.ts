/**
 * A1 (§6.10, ML5 exit): qualified carry over the physical surface stage.
 *
 * Ground is a 12 × 4 storey of height 3. `Add a floor above` puts Gallery at
 * 3.25 on a 0.25 m slab that claims the Ground Room's lid. A stationary Ground
 * terrace (an L) sits at the same top height east and north-east of the slab.
 * The movement lowers Gallery by 0.2 m.
 */
import { describe, expect, it } from 'vitest';
import { compileLayoutDocumentFreshly, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { planAddFloorAbove, validateLayoutDocument } from '@portfolio/layout-core/level';
import type { LayoutDocument } from '@portfolio/layout-core/wall';
import {
	levelDatumMovement,
	planArchitecturalMovement,
	type ArchitecturalMovementHost,
} from '@portfolio/project-model/scene-planning';
import type { SceneEntity, SceneObjectCluster } from '@portfolio/project-model/scene';
import { slab, storey } from '../../layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../layout-core/tests/__fixtures__/layout-id-capture';

const FLOOR = 3.25;

function world() {
	const ground = storey('ground', 0, 3);
	const raised = planAddFloorAbove(
		ground,
		compileLayoutDocumentFreshly(ground).geometry,
		{ roomId: ground.rooms[0]!.id },
		captureFor('a1-floor-above'),
	);
	if (raised.kind !== 'planned') throw new Error(raised.message);
	const terrace: LayoutVec2[] = [
		[12.1, -2],
		[16, -2],
		[16, 8],
		[11, 8],
		[11, 4.1],
		[12.1, 4.1],
	];
	const document = {
		...raised.document,
		regions: [
			...raised.document.regions,
			{
				...slab('terrace', 'ground', 'floor', FLOOR, terrace),
				name: 'Terrace',
			},
		],
	} as LayoutDocument;
	const gate = validateLayoutDocument(document);
	if (!gate.success) throw new Error(gate.issues[0]!.message);
	const levelId = raised.levelId;
	expect(document.levels.find(({ id }) => id === levelId)!.elevation).toBe(FLOOR);
	return {
		document,
		geometry: compileLayoutDocumentFreshly(document).geometry,
		levelId,
		groundWallId: ground.walls[0]!.id,
		galleryWallId: raised.floorAbove!.createdWallIds[0]!,
	};
}

const material = { materialId: 'm', castShadow: true, receiveShadow: true };

function box(
	id: string,
	[x, base, z]: readonly number[],
	[w, h, d]: readonly number[],
	rotation = [0, 0, 0],
): SceneEntity {
	return {
		id,
		name: id,
		kind: 'primitive',
		primitive: 'box',
		dimensions: { width: w!, height: h!, depth: d! },
		position: [x!, base! + h! / 2, z!],
		rotation,
		...material,
	} as unknown as SceneEntity;
}

function cylinder(
	id: string,
	[x, base, z]: readonly number[],
	radius: number,
	height: number,
): SceneEntity {
	return {
		id,
		name: id,
		kind: 'primitive',
		primitive: 'cylinder',
		dimensions: { radius, height },
		position: [x!, base! + height / 2, z!],
		rotation: [0, 0, 0],
		...material,
	} as unknown as SceneEntity;
}

function model(id: string, position: readonly number[], rotation = [0, 0, 0]): SceneEntity {
	return {
		id,
		name: id,
		kind: 'model',
		assetId: 'asset',
		position,
		rotation,
	} as unknown as SceneEntity;
}

function light(id: string, position: readonly number[]): SceneEntity {
	return {
		id,
		name: id,
		kind: 'light',
		light: 'point',
		color: '#fff',
		intensity: 1,
		castShadow: false,
		position,
		rotation: [0, 0, 0],
	} as unknown as SceneEntity;
}

function artwork(id: string, position: readonly number[]): SceneEntity {
	return {
		id,
		name: id,
		kind: 'artwork',
		widthMeters: 1,
		position,
		rotation: [0, 0, 0],
	} as unknown as SceneEntity;
}

// The lamp sits by the terrace's convex corner (11, 4.1): its bounds reach the
// terrace, its circumscribed 32-gon does not (0.226 m from the corner > 0.201 m).
const LAMP: readonly number[] = [10.84, FLOOR, 3.94];

function a1Scene(walls: { groundWallId: string; galleryWallId: string }) {
	const entities: SceneEntity[] = [
		box('bench', [2, FLOOR, 1], [1, 0.5, 0.4]),
		box('stack-1', [4, FLOOR, 1], [0.5, 0.4, 0.5]),
		box('stack-2', [4, FLOOR + 0.4, 1], [0.5, 0.4, 0.5]),
		box('stack-3', [4, FLOOR + 0.8, 1], [0.5, 0.4, 0.5]),
		cylinder('lamp', LAMP, 0.2, 1.4),
		model('lamp-model', LAMP),
		artwork('gallery-art', [6, FLOOR + 1.5, 0.1]),
		model('pendant', [6, 3, 1.5]),
		light('pendant-bulb', [6, 2.6, 1.5]),
		// Centre on the slab, 0.2 m over the terrace edge: confirmed on both.
		box('straddler', [11.9, FLOOR, 2], [0.8, 0.4, 0.8]),
		box('settee', [8, FLOOR, 1], [1.6, 0.8, 0.8]),
		box('side-table', [11.9, FLOOR, 0.5], [0.8, 0.5, 0.6]),
		// Shares only the terrace edge (zero area): exact, so carried.
		box('edge-sitter', [11.7, FLOOR, 3], [0.8, 0.4, 0.6]),
		model('tilted', [4, FLOOR + 0.3, 3], [0.3, 0, 0]),
		box('plate-a', [6, FLOOR + 1.75, 3], [0.4, 2e-7, 0.4]),
		box('plate-b', [6, FLOOR + 1.75 + 2e-7, 3], [0.4, 2e-7, 0.4]),
		box('drone', [2, FLOOR + 1, 3], [0.3, 0.1, 0.3]),
		light('reading-light', [9, FLOOR + 2, 3]),
		artwork('ground-art', [6, 1.5, 0.1]),
		box('statue', [9, 0, 3], [0.5, 2.9, 0.5]),
	];
	const clusters: SceneObjectCluster[] = [
		{ id: 'fixture', name: 'Pendant', memberIds: ['pendant', 'pendant-bulb'] },
		{ id: 'lounge', name: 'Lounge', memberIds: ['settee', 'side-table'] },
	];
	const host: ArchitecturalMovementHost = {
		modelResource: (entity) =>
			entity.id === 'lamp-model'
				? {
						contactMinY: 0,
						bounds: { min: [-0.2, 0, -0.2], max: [0.2, 1.4, 0.2] },
					}
				: entity.id === 'tilted'
					? {
							contactMinY: 0,
							bounds: { min: [-0.3, 0, -0.3], max: [0.3, 0.6, 0.3] },
						}
					: null,
		ceilingFixture: (entity) =>
			entity.id === 'pendant'
				? {
						top: 0,
						canopy: [
							[-0.1, -0.1],
							[0.1, -0.1],
							[0.1, 0.1],
							[-0.1, 0.1],
						],
					}
				: null,
		artworkHostWallId: (entity) =>
			entity.id === 'gallery-art'
				? walls.galleryWallId
				: entity.id === 'ground-art'
					? walls.groundWallId
					: null,
	};
	return { entities, clusters, host };
}

function plan(reverse = false) {
	const fixture = world();
	const scene = a1Scene(fixture);
	const entities = reverse ? [...scene.entities].reverse() : scene.entities;
	const clusters = reverse ? [...scene.clusters].reverse() : scene.clusters;
	return {
		fixture,
		plan: planArchitecturalMovement({
			geometry: fixture.geometry,
			scene: { entities, clusters },
			movement: levelDatumMovement(fixture.levelId, -0.2),
			host: scene.host,
		}),
	};
}

const reasons = (stays: readonly { rootId: string; reason: string }[]) =>
	Object.fromEntries(stays.map(({ rootId, reason }) => [rootId, reason]));

describe('A1 · planArchitecturalMovement over stage surfaces', () => {
	it('carries what rests wholly on the moving Level, and a pendant under its slab', () => {
		const { plan: result } = plan();
		expect(result.carried).toEqual([
			'bench',
			'edge-sitter',
			'gallery-art',
			'lamp',
			'pendant',
			'pendant-bulb',
			'stack-1',
			'stack-2',
			'stack-3',
		]);
		const moved = new Map(result.entities.map((entity) => [entity.id, entity.position]));
		expect(moved.get('stack-3')![1]).toBeCloseTo(FLOOR + 1 - 0.2, 12);
		expect(moved.get('pendant')).toEqual([6, 2.8, 1.5]);
		expect(moved.get('statue')).toEqual([9, 1.45, 3]);
	});

	it('names each staying root near the movement with its reason', () => {
		const { plan: result } = plan();
		expect(reasons(result.stays)).toEqual({
			drone: 'not-resting',
			'lamp-model': 'possible-stationary-support',
			'plate-a': 'unresolved-support',
			'plate-b': 'unresolved-support',
			settee: 'group-member-stays',
			'side-table': 'mixed-support',
			straddler: 'mixed-support',
			tilted: 'unknown-contact',
		});
		expect(result.stays.find(({ rootId }) => rootId === 'settee')!.member).toEqual({
			rootId: 'side-table',
			reason: 'mixed-support',
		});
		expect(result.stays.find(({ rootId }) => rootId === 'straddler')!.support).toEqual({
			kind: 'surface',
			owner: { kind: 'region', id: 'terrace', floorId: 'ground' },
		});
		expect(result.keepsPosition).toEqual(['reading-light']);
		// Ground content resting on Ground architecture is not disclosed.
		expect(result.stays.map(({ rootId }) => rootId)).not.toContain('ground-art');
		expect(result.carried).not.toContain('ground-art');
	});

	it('warns, never refuses: lost support and a newly intersected statue', () => {
		const { fixture, plan: result } = plan();
		const slabId = fixture.document.regions.find(
			(region) => region.levelId === fixture.levelId,
		)!.id;
		expect(result.warnings).toEqual([
			{
				rootId: 'side-table',
				kind: 'loses-part-of-support',
				support: {
					kind: 'surface',
					owner: { kind: 'region', id: 'terrace', floorId: 'ground' },
				},
			},
			{
				rootId: 'statue',
				kind: 'intersects-moved-architecture',
				architecture: { kind: 'region', id: slabId },
			},
			{
				rootId: 'straddler',
				kind: 'loses-part-of-support',
				support: {
					kind: 'surface',
					owner: { kind: 'region', id: 'terrace', floorId: 'ground' },
				},
			},
		]);
	});

	it('gives the same plan for reversed input order', () => {
		const forward = plan().plan;
		const reversed = plan(true).plan;
		expect(reversed.carried).toEqual(forward.carried);
		expect(reversed.stays).toEqual(forward.stays);
		expect(reversed.warnings).toEqual(forward.warnings);
		expect(reversed.keepsPosition).toEqual(forward.keepsPosition);
		const byId = (entities: readonly SceneEntity[]) =>
			new Map(entities.map((entity) => [entity.id, entity]));
		expect(byId(reversed.entities)).toEqual(byId(forward.entities));
	});

	it('carries a group whose members rest on each other, and never a floating cycle', () => {
		const fixture = world();
		const movement = levelDatumMovement(fixture.levelId, 0.5);
		const stacked = planArchitecturalMovement({
			geometry: fixture.geometry,
			scene: {
				entities: [
					box('top', [2, FLOOR + 0.4, 1], [0.4, 0.4, 0.4]),
					box('base', [2, FLOOR, 1], [0.6, 0.4, 0.6]),
				],
				clusters: [{ id: 'g', name: 'G', memberIds: ['top', 'base'] }],
			},
			movement,
		});
		expect(stacked.carried).toEqual(['base', 'top']);
		const floating = planArchitecturalMovement({
			geometry: fixture.geometry,
			scene: {
				entities: [
					box('plate-a', [6, FLOOR + 1.75, 3], [0.4, 2e-7, 0.4]),
					box('plate-b', [6, FLOOR + 1.75 + 2e-7, 3], [0.4, 2e-7, 0.4]),
				],
				clusters: [{ id: 'pair', name: 'Pair', memberIds: ['plate-a', 'plate-b'] }],
			},
			movement,
		});
		expect(floating.carried).toEqual([]);
		expect(reasons(floating.stays)).toEqual({
			'plate-a': 'unresolved-support',
			'plate-b': 'unresolved-support',
		});
	});

	it('uses exact footprints for boxes and conservative ones for everything else', () => {
		const fixture = world();
		const movement = levelDatumMovement(fixture.levelId, 0.1);
		const shapes = (entities: SceneEntity[]) =>
			planArchitecturalMovement({
				geometry: fixture.geometry,
				scene: { entities },
				movement,
				host: {
					modelResource: () => ({
						contactMinY: 0,
						bounds: { min: [-0.3, 0, -0.3], max: [0.3, 0.5, 0.3] },
					}),
				},
			});
		// A box rotated 45° whose corners reach past the edge, and one that stops at it.
		const reach = 0.3 * Math.SQRT2;
		const turned = shapes([
			box('turned', [12.1 - reach + 0.01, FLOOR, 2], [0.6, 0.3, 0.6], [0, Math.PI / 4, 0]),
		]);
		expect(reasons(turned.stays)).toEqual({ turned: 'mixed-support' });
		const clear = shapes([
			box('turned', [12.1 - reach - 0.01, FLOOR, 2], [0.6, 0.3, 0.6], [0, Math.PI / 4, 0]),
		]);
		expect(clear.carried).toEqual(['turned']);
		// A model with the same clearance has bounds only: they reach the terrace, so it may rest there.
		const bounded = shapes([model('chair', [12.1 - 0.29, FLOOR, 2])]);
		expect(reasons(bounded.stays)).toEqual({
			chair: 'possible-stationary-support',
		});
		// It stays while the slab under it rises: that buries its base, so it is warned.
		expect(bounded.warnings.map(({ kind }) => kind)).toEqual(['intersects-moved-architecture']);
		// A sphere is decided at its tangent point.
		const ball = {
			...box('ball', [12.05, FLOOR, 2], [0, 0, 0]),
			primitive: 'sphere',
			dimensions: { radius: 0.2 },
			position: [12.05, FLOOR + 0.2, 2],
		} as unknown as SceneEntity;
		expect(shapes([ball]).carried).toEqual(['ball']);
	});

	it('reads ML4 support eligibility: an overhead Region top is never a floor', () => {
		const fixture = world();
		const canopy = {
			...slab(
				'canopy',
				fixture.levelId,
				'overhead',
				2.5,
				[
					[1, 1],
					[3, 1],
					[3, 3],
					[1, 3],
				],
				0.2,
			),
			name: 'Canopy',
		};
		const document = { ...fixture.document, regions: [...fixture.document.regions, canopy] };
		const gate = validateLayoutDocument(document);
		if (!gate.success) throw new Error(gate.issues[0]!.message);
		const geometry = compileLayoutDocumentFreshly(document as LayoutDocument).geometry;
		const top = FLOOR + 2.7;
		expect(
			geometry.surfaces!.some(({ owner, facing }) => owner.id === 'canopy' && facing === 'up'),
		).toBe(true);
		const plan = planArchitecturalMovement({
			geometry,
			scene: {
				entities: [
					box('on-canopy', [2, top, 2], [0.4, 0.2, 0.4]),
					box('on-floor', [6, FLOOR, 2], [0.4, 0.2, 0.4]),
				],
			},
			movement: levelDatumMovement(fixture.levelId, 0.5),
		});
		expect(plan.carried).toEqual(['on-floor']);
		expect(plan.carried).not.toContain('on-canopy');
	});
});
