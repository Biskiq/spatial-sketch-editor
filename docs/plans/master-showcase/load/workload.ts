// Disposable F2 inputs only. Reuse the editor grid and the workshop's accepted addresses.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import {
	buildGrid,
	addOpenings,
	sequentialCaptures,
} from '../../../../apps/editor/perf/lib/workloads/grid';
import {
	createEmptyUnitEnvelope,
	createEmptyUnitSceneDocument,
	normalizeUnitEnvelope,
	validateProjectEnvelope,
	readUnitEnvelopeForSave,
	serializeProjectEnvelope,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import type {
	SceneEntity,
	SceneFormSource,
	Vec3,
	ObjectDefinition,
} from '@portfolio/project-model/scene';
import { writeDefinition } from '../../../../packages/project-model/src/scene-planning/object-definition-planner';

const workshop = createRequire(import.meta.url)('../workshop/trials.js');
export const bed = workshop.draw(5, [150, 330]);
assert(bed.ok && bed.kept.length === 98);

export function shell(k = 3) {
	function tier(prefix: string) {
		const ids = sequentialCaptures(prefix);
		return addOpenings(buildGrid(k, ids), ids);
	}
	const a = tier('lower'),
		b = tier('upper');
	return {
		...a,
		levels: [...a.levels, { id: 'upper', name: 'Upper', elevation: 5 }],
		junctions: [...a.junctions, ...b.junctions],
		walls: [...a.walls, ...b.walls.map((w) => ({ ...w, levelId: 'upper' }))],
		rooms: [...a.rooms, ...b.rooms],
		openings: [...a.openings, ...b.openings],
	};
}

const finish = { materialId: 'paper-aged', castShadow: true, receiveShadow: true } as const;
const xyz = (): Vec3 => [0, 0, 0];
function block(id: string, position: Vec3, width: number, height: number, depth: number): SceneEntity {
	return {
		id,
		name: id,
		position,
		rotation: xyz(),
		...finish,
		kind: 'primitive',
		primitive: 'box',
		dimensions: { width, height, depth },
		scale: 1,
	};
}

export function spine(height = 0.25): SceneFormSource {
	return {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			extent: height,
			holes: [],
			outline: [
				[-0.02, -0.1],
				[0.02, -0.1],
				[0.02, 0.1],
				[-0.02, 0.1],
			].map(([u, v], i) => ({ key: i + 1, u, v, smooth: false })),
		},
		scale: [1, 1, 1],
		nextKey: 5,
	};
}
const sequence = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i));
export function definition(id: string, rows = 6): ObjectDefinition {
	return {
		components: [],
		bindings: [],
		parameters: [],
		repeats: sequence(rows, (row) => ({
			id: id + '-row-' + row,
			name: 'Spines',
			axis: 'x' as const,
			spacing: 0.048,
			origin: [0, row * 0.32, 0] as Vec3,
			template: { rotation: xyz(), leaf: { kind: 'form' as const, form: spine(), ...finish } },
			members: sequence(16, (slot) => ({ id: id + '-' + row + '-' + slot, suppressed: false })),
		})),
	};
}

export type Load = {
	cases: number;
	kind?: 'box' | 'form' | 'repeat';
	variants?: number;
	rowsPerRoot?: 1 | 2 | 3 | 6;
	extras?: 'home' | 'beds';
};
export const loads: Record<string, Load> = {
	shell: { cases: 0 },
	bay: { cases: 1 },
	run: { cases: 3 },
	pair: { cases: 6 },
	home: { cases: 6, extras: 'home' },
	beds: { cases: 6, extras: 'beds' },
	form: { cases: 6, kind: 'form' },
	distinct: { cases: 6, kind: 'form', variants: 576 },
	repeat: { cases: 6, kind: 'repeat' },
};

export const folio = 'case-2-2-4'; // west, case 3, row 3, slot 5
export const ray = {
	origin: [1 + 2 * 0.86 + 4 * 0.048, 5 + 2 * 0.32 + 0.125, 2] as Vec3,
	direction: [0, 0, -1] as Vec3,
};
export async function fixture(load: Load, layout = shell()): Promise<ProjectEnvelope> {
	// Chair 0 is present even in the control, so every one-object edit has the same address.
	const entities: SceneEntity[] = [block('chair-0', [9, 0.45, 9], 0.48, 0.9, 0.48)];
	const definitions = new Map<string, ObjectDefinition>();
	for (let c = 0; c < load.cases; c++) {
		const id = 'case-' + c,
			x = 1 + (c % 3) * 0.86,
			z = c < 3 ? 1 : 7;
		if (load.kind === 'repeat') {
			const rows = load.rowsPerRoot ?? 6,
				source = definition(id);
			for (let start = 0; start < 6; start += rows) {
				const root = rows === 6 ? id : id + '-from-' + start;
				entities.push({
					kind: 'assembly',
					id: root,
					name: root,
					position: [x, 5, z],
					rotation: xyz(),
					definitionId: root + '-def',
					definitionRevision: root + '-rev',
				});
				definitions.set(root, { ...source, repeats: source.repeats!.slice(start, start + rows) });
			}
			continue;
		}
		for (let j = 0; j < 96; j++) {
			const row = Math.floor(j / 16),
				slot = j % 16,
				key = id + '-' + row + '-' + slot;
			const px = x + slot * 0.048,
				py = 5 + row * 0.32;
			const height = (2500 + ((96 * c + j) % (load.variants ?? 1))) / 10000;
			entities.push(
				load.kind === 'form'
					? {
							kind: 'form',
							id: key,
							name: key,
							position: [px, py, z],
							rotation: xyz(),
							...finish,
							form: spine(height),
						}
					: block(key, [px, py + height / 2, z], 0.04, height, 0.2),
			);
		}
	}
	if (load.extras) {
		for (let i = 1; i < 6; i++)
			entities.push(block('chair-' + i, [8 + i * 0.65, 0.45, 10], 0.48, 0.9, 0.48));
		for (let i = 0; i < 24; i++) {
			entities.push(
				block('place-' + i, [8 + (i % 8) * 0.28, 0.8, 7 + Math.floor(i / 8) * 0.32], 0.22, 0.08, 0.22),
			);
			entities.push(
				block('sheet-' + i, [14 + (i % 2), 0.5 + Math.floor(i / 2) * 0.16, 3], 0.7, 0.012, 0.52),
			);
		}
	}
	if (load.extras === 'beds') {
		for (let b = 0; b < 4; b++)
			for (const [x, z, i] of bed.kept) {
				entities.push(
					block('bed-' + b + '-' + i, [1 + b * 5 + x / 1000, 0.25, 20 + z / 1000], 0.2, 0.5, 0.2),
				);
			}
	}
	const id = 'load-626';
	let env = await createEmptyUnitEnvelope({
		id,
		name: 'Load coupon',
		acceptedRevision: { projectId: id, revisionId: 'boot' },
		layout,
		scene: { ...createEmptyUnitSceneDocument(), entities },
	});
	for (const entity of entities)
		if (entity.kind === 'assembly') {
			env = writeDefinition(
				env,
				entity.definitionId,
				entity.definitionRevision,
				definitions.get(entity.id)!,
			);
		}
	// The definition reader drops empty optional lists. Only digest the admitted shape.
	const read = validateProjectEnvelope(env);
	assert(read.success && read.closure.length === 0);
	const normalized = await normalizeUnitEnvelope(read.envelope);
	const reopened = await readUnitEnvelopeForSave(serializeProjectEnvelope(normalized));
	if (reopened.kind !== 'read') throw Error(JSON.stringify(reopened));
	return reopened.envelope;
}
