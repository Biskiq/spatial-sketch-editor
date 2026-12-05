import { describe, expect, it } from 'vitest';

import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	LAYOUT_UNIT_FORMAT_VERSION,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	createProjectEnvelope,
	createUnitAcceptanceAdapter,
	serializeProjectEnvelope,
	validateProjectEnvelope,
} from '@portfolio/project-model/units';

function observe<T>(work: () => T): { result: T; counts: Map<string, number> } {
	const counts = new Map<string, number>();
	const previous = setWorkObserver({
		span() {},
		count(name, amount) {
			counts.set(name, (counts.get(name) ?? 0) + amount);
		},
	});
	try {
		return { result: work(), counts };
	} finally {
		setWorkObserver(previous);
	}
}

describe('ML1 · hot acceptance layout gate', () => {
	it('reads one one-Level layout once, not once per projection', async () => {
		const built = await createProjectEnvelope({
			id: 'project-hot',
			name: 'Hot path',
			acceptedRevision: { projectId: 'project-hot', revisionId: 'revision-1' },
			dependencyLock: { formatVersion: 1, entries: [] },
			layout: { unitId: 'unit-layout', data: createEmptyWallFirstLayoutDocument() },
			scene: {
				unitId: 'unit-scene',
				data: {
					formatVersion: SCENE_UNIT_FORMAT_VERSION,
					textures: [],
					materials: [],
					entities: [],
				},
			},
			camera: {
				unitId: 'unit-camera',
				data: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: [], connections: [] },
			},
			experience: {
				unitId: 'unit-experience',
				data: { formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION, experiences: [] },
			},
			resources: {
				unitId: 'unit-resources',
				data: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources: [] },
			},
		});
		// A fresh parsed envelope has no frozen-payload cache hit, so this count is
		// the work a real admission performs.
		const candidate = JSON.parse(serializeProjectEnvelope(built)) as unknown;
		const observed = observe(() => validateProjectEnvelope(candidate));
		expect(observed.result.success).toBe(true);
		expect(observed.counts.get('validation:payload-read:layout')).toBe(1);
		// The full gate's one-Level projection is the parsed document itself; the
		// projection must not trigger a second structural parse.
		expect(observed.counts.get('validation:layout-document')).toBe(1);
		expect(LAYOUT_UNIT_FORMAT_VERSION).toBe(15);
	});

	it('refuses a malformed second Layout candidate instead of throwing', async () => {
	const base = await createProjectEnvelope({
		id: 'project-malformed',
		name: 'Malformed hot path',
		acceptedRevision: { projectId: 'project-malformed', revisionId: 'revision-1' },
		dependencyLock: { formatVersion: 1, entries: [] },
		layout: { unitId: 'unit-layout', data: createEmptyWallFirstLayoutDocument() },
		scene: {
			unitId: 'unit-scene',
			data: { formatVersion: SCENE_UNIT_FORMAT_VERSION, textures: [], materials: [], entities: [] },
		},
		camera: {
			unitId: 'unit-camera',
			data: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: [], connections: [] },
		},
		experience: {
			unitId: 'unit-experience',
			data: { formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION, experiences: [] },
		},
		resources: {
			unitId: 'unit-resources',
			data: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources: [] },
		},
	});
	const adapter = createUnitAcceptanceAdapter();
	const candidate = JSON.parse(serializeProjectEnvelope(base)) as {
		units: { layout: { data: Record<string, unknown> } };
	};
	expect((await adapter.admit(candidate, [])).kind).toBe('admitted');
	candidate.units.layout.data.extraRootKey = true;
	await expect(adapter.admit(candidate, [])).resolves.toMatchObject({ kind: 'rejected' });
	delete candidate.units.layout.data.levels;
	await expect(adapter.admit(candidate, [])).resolves.toMatchObject({ kind: 'rejected' });
	});

	it('uses the incremental gate on the second accepted Layout edit', async () => {
		const buildEnvelope = (layout: unknown) =>
			createProjectEnvelope({
				id: 'project-hot',
				name: 'Hot path',
				acceptedRevision: { projectId: 'project-hot', revisionId: 'revision-1' },
				dependencyLock: { formatVersion: 1, entries: [] },
				layout: { unitId: 'unit-layout', data: layout as never },
				scene: {
					unitId: 'unit-scene',
					data: {
						formatVersion: SCENE_UNIT_FORMAT_VERSION,
						textures: [],
						materials: [],
						entities: [],
					},
				},
				camera: {
					unitId: 'unit-camera',
					data: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: [], connections: [] },
				},
				experience: {
					unitId: 'unit-experience',
					data: { formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION, experiences: [] },
				},
				resources: {
					unitId: 'unit-resources',
					data: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources: [] },
				},
			});
		const baseLayout = createEmptyWallFirstLayoutDocument();
		const editedLayout = {
			...createEmptyWallFirstLayoutDocument(),
			objects: [
				{
					id: 'object-hot',
					levelId: baseLayout.levels[0]!.id,
					kind: 'box' as const,
					position: [1, 0.5, 1] as [number, number, number],
					rotation: [0, 0, 0] as [number, number, number],
					dimensions: [1, 1, 1] as [number, number, number],
				},
			],
		};


		const base = await buildEnvelope(baseLayout);
		const edited = await buildEnvelope(editedLayout);
		const adapter = createUnitAcceptanceAdapter();
		const firstCandidate = JSON.parse(serializeProjectEnvelope(base)) as unknown;
		const editedCandidate = JSON.parse(serializeProjectEnvelope(edited)) as unknown;
		const first = await adapter.admit(firstCandidate, []);
		expect(first.kind).toBe('admitted');

		const counts = new Map<string, number>();
		const previous = setWorkObserver({
			span() {},
			count(name, amount) {
				counts.set(name, (counts.get(name) ?? 0) + amount);
			},
		});
		let second: Awaited<ReturnType<typeof adapter.admit>>;
		try {
			second = await adapter.admit(editedCandidate, []);
		} finally {
			setWorkObserver(previous);
		}
		expect(second.kind).toBe('admitted');
		expect(counts.get('validation:gate:incremental')).toBe(1);
		expect(counts.get('validation:gate:recordsParsed')).toBeGreaterThan(0);
		expect(counts.get('validation:layout-document')).toBeUndefined();
	});
});
