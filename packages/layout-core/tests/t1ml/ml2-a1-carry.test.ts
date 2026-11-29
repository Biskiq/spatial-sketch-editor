/**
 * DISPOSABLE — A1 support-qualified carry. The supports are real-compile surfaces
 * passed through the simulated exposed-surface stage; the planner is simulated.
 */
import { describe, expect, it } from 'vitest';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { blocking } from './ml-harness';
import { UPPER, stack } from './ml2-fixtures';
import {
	boxFootprint,
	carriersOf,
	compile2,
	containsPoint,
	diskFootprint,
	exposedSurfaces,
	planCarry,
	rectRing,
	roomsOf,
	type CarryRoot2,
} from './ml2-harness';

const doc = stack(UPPER - 0.25);
doc.regions.push({
	id: 'terrace', levelId: 'ground', role: 'floor',
	footprint: { kind: 'polygon', points: rectRing(12.1, 1, 15, 4) as LayoutVec2[] },
	elevation: UPPER, thickness: 0.2, form: { kind: 'flat' }, intendedGaps: [],
});
const compiled = compile2(doc);
const rooms = roomsOf(compiled.geometry);
const { surfaces, material } = exposedSurfaces({ rooms, carriers: carriersOf(compiled.geometry), voids: [] });
const upperRooms = new Set(rooms.filter((room) => room.floorY === UPPER).map((room) => room.id));
const upperWalls = new Set(doc.walls.filter((wall) => wall.levelId === 'upper').map((wall) => wall.id));
const groundWall = doc.walls.find((wall) => wall.levelId === 'ground')!.id;

const box = (id: string, x: number, z: number, w: number, d: number, base: number, top: number, extra: Partial<CarryRoot2> = {}): CarryRoot2 => ({
	id, contact: 'exact', base, top, footprint: boxFootprint(x, z, w, d), topFootprint: boxFootprint(x, z, w, d), ...extra,
});

const roots: CarryRoot2[] = [
	box('bench', 2, 2, 1.2, 0.4, UPPER, UPPER + 0.45),
	box('plinth', 6, 1, 0.6, 0.6, UPPER, UPPER + 1),
	box('statue', 6, 1, 0.4, 0.4, UPPER + 1, UPPER + 2.2),
	box('vase', 6, 1, 0.2, 0.2, UPPER + 2.2, UPPER + 2.5),
	box('straddler', 11.8, 2, 1.0, 0.4, UPPER, UPPER + 0.45),
	box('chair', 3, 3, 0.5, 0.5, UPPER, UPPER + 0.9, { cluster: 'set' }),
	box('settee', 11.8, 3.5, 1.0, 0.4, UPPER, UPPER + 0.45, { cluster: 'set' }),
	{ id: 'lamp-exact', contact: 'exact', base: UPPER, top: UPPER + 1.6, footprint: diskFootprint(11.85, 0.75, 0.3), topFootprint: diskFootprint(11.85, 0.75, 0.3) },
	{ id: 'lamp-model', contact: 'conservative', base: UPPER, top: UPPER + 1.6, footprint: boxFootprint(11.85, 0.75, 0.6, 0.6), topFootprint: boxFootprint(11.85, 0.75, 0.6, 0.6) },
	{ id: 'tilted', contact: 'unknown', base: null, top: UPPER + 0.5, footprint: boxFootprint(9, 1, 0.5, 0.5), topFootprint: boxFootprint(9, 1, 0.5, 0.5) },
	box('loop-a', 9, 3, 0.4, 0.4, UPPER + 0.5, UPPER + 0.5),
	box('loop-b', 9, 3, 0.4, 0.4, UPPER + 0.5, UPPER + 0.5),
	box('drone', 2, 3, 0.3, 0.3, UPPER + 1.5, UPPER + 1.8),
	{ id: 'art-upper', contact: 'exact', base: null, top: UPPER + 2, footprint: [], topFootprint: [], host: { kind: 'wall', wallId: [...upperWalls][0]! } },
	{ id: 'art-ground', contact: 'exact', base: null, top: 2.5, footprint: [], topFootprint: [], host: { kind: 'wall', wallId: groundWall } },
	{ id: 'pendant', contact: 'exact', base: null, top: UPPER - 0.25, footprint: diskFootprint(6, 2, 0.2), topFootprint: [], host: { kind: 'overhead' } },
	box('ground-statue', 3, 2, 0.5, 0.5, 0, 3.6),
	{ id: 'light', contact: 'free', base: null, top: UPPER + 2, footprint: [], topFootprint: [] },
];

const plan = planCarry({
	surfaces,
	movingOwner: (owner) => upperRooms.has(owner) || owner === 'slab',
	movingWall: (wallId) => upperWalls.has(wallId),
	roots,
	movedCarriers: [{ footprint: rectRing(-0.1, -0.1, 12.1, 4.1), bottomY: UPPER - 0.25 - 0.3, topY: UPPER - 0.3 }],
});
const reason = (id: string) => plan.stay.find((entry) => entry.id === id)?.reason;

describe('A1 — support-qualified, one-shot carry when the Upper datum moves', () => {
	it('the fixture compiles cleanly', () => expect(blocking(compiled.issues)).toEqual([]));

	it('carries resting, stacked, wall-hung and soffit-mounted content whose every qualified support moves', () => {
		expect(plan.carry).toEqual(expect.arrayContaining(['bench', 'plinth', 'statue', 'vase', 'lamp-exact', 'art-upper', 'pendant']));
	});

	it('a pendant in a Ground room carries because its soffit is the moving slab, not because of its Level', () => {
		expect(plan.carry).toContain('pendant');
		expect(reason('art-ground')).toBe('rests-on-stationary');
	});

	it('mixed contact stays and warns; a centre-sample rule would have carried it', () => {
		expect(reason('straddler')).toBe('mixed-support');
		expect(containsPoint(material.get('slab')!, [11.8, 2])).toBe(true);
		expect(plan.warnings).toContainEqual({ id: 'straddler', code: 'loses-part-of-support' });
	});

	it('a group moves whole or not at all', () => {
		expect(reason('settee')).toBe('mixed-support');
		expect(reason('chair')).toBe('group-member-stays');
	});

	it('exact footprints avoid false stays; conservative footprints never claim contact they cannot prove', () => {
		expect(plan.carry).toContain('lamp-exact');
		expect(reason('lamp-model')).toBe('mixed-support');
	});

	it('unknown contact, cycles and hovering content never qualify themselves', () => {
		expect(reason('tilted')).toBe('unknown-contact');
		expect(reason('loop-a')).toBe('unresolved-support');
		expect(reason('loop-b')).toBe('unresolved-support');
		expect(reason('drone')).toBe('not-resting');
		expect(reason('light')).toBe('keeps-position');
	});

	it('stationary content newly intersected by the moved slab is a warning, never a refusal', () => {
		expect(reason('ground-statue')).toBe('rests-on-stationary');
		expect(plan.warnings).toContainEqual({ id: 'ground-statue', code: 'intersects-moved-architecture' });
	});

	it('the partition is deterministic: a reversed root order gives the same plan', () => {
		const reversed = planCarry({
			surfaces,
			movingOwner: (owner) => upperRooms.has(owner) || owner === 'slab',
			movingWall: (wallId) => upperWalls.has(wallId),
			roots: [...roots].reverse(),
			movedCarriers: [{ footprint: rectRing(-0.1, -0.1, 12.1, 4.1), bottomY: UPPER - 0.55, topY: UPPER - 0.3 }],
		});
		expect([...reversed.carry].sort()).toEqual([...plan.carry].sort());
		expect([...reversed.stay].sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual([...plan.stay].sort((a, b) => (a.id < b.id ? -1 : 1)));
	});
});
