#!/usr/bin/env node
/**
 * #353-A Stage seed: a lit room with an occluding doorway Wall, one shipped
 * fixture with its exact Point emitter, a Warm 4× Spot at 33.9° placed near the
 * far wall, and one enterable Presentation so the real visitor Preview can be
 * compared with Plan Paper/Living.
 *
 * The Spot is a bounded recreation of the owner's reported condition (a Spot
 * near/behind a wall relative to the viewed floor), not the original three-room
 * gallery. One project per shipped fixture and backend keeps the fixture-specific
 * casts separable; nothing here is a bias or projection correction.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	computeEnvelopeSourceContentId,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	serializeProjectEnvelope,
	skyFromPreset,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION
} from '@portfolio/project-model/units';
import {
	SAVE_ACCEPTED_SOURCE_VERSION,
	SAVE_CONTENT_IDENTITY_SCHEME
} from '@portfolio/project-model/save';
import { shippedModelResourceEntry } from '@portfolio/project-model/scene-planning';
import {
	createEmptyWallFirstLayoutDocument,
	planCreateWallFirstOpening,
	planWallChain
} from '@portfolio/layout-core/wall';
import { freshCapture } from '../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { rotationForLightDirection } from '$lib/authoring/look/light-aim';
import type { SceneEntity, SceneLightEntity } from '@portfolio/project-model/scene';

const stack = JSON.parse(
	(await import('node:fs')).readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'),
);
const editor = `http://localhost:${stack.ports.editor}`;
const api = `http://localhost:${stack.ports.api}`;
const password = 'p6-seed-password';

type FixtureSeed = {
	readonly key: 'hanging' | 'lantern';
	readonly assetId: 'fixture-hanging-industrial' | 'fixture-lantern-chandelier-01';
	readonly name: string;
	readonly position: readonly [number, number, number];
	readonly anchor: readonly [number, number, number];
};

const FIXTURES: readonly FixtureSeed[] = [
	{
		key: 'hanging',
		assetId: 'fixture-hanging-industrial',
		name: 'Hanging Industrial Lamp',
		position: [1.5, 3, 2.2],
		anchor: [0, -1.07433720549196, 0]
	},
	{
		key: 'lantern',
		assetId: 'fixture-lantern-chandelier-01',
		name: 'Lantern Chandelier 01',
		position: [2.2, 3, 1.3],
		anchor: [
			-0.000171796309850642,
			-0.5283292379478954,
			-0.009521324392462536
		]
	}
];

function layoutWithDoorway() {
	const base = createEmptyWallFirstLayoutDocument();
	const room = planWallChain({
		baseline: base,
		points: [
			[0, 0],
			[7, 0],
			[7, 4],
			[0, 4]
		],
		close: true,
		height: 3,
		capture: freshCapture(),
		levelId: base.levels[0]!.id
	});
	if (room.kind !== 'success') throw new Error(`room: ${JSON.stringify(room.rejection)}`);
	const levelId = room.document.levels[0]!.id;
	const partition = planWallChain({
		baseline: room.document,
		points: [
			[3.5, 0],
			[3.5, 4]
		],
		close: false,
		height: 3,
		capture: freshCapture(),
		levelId
	});
	if (partition.kind !== 'success') throw new Error(`partition: ${JSON.stringify(partition.rejection)}`);
	const wallId = partition.createdWallIds[0];
	if (wallId === undefined) throw new Error('partition created no wall');
	const doorway = planCreateWallFirstOpening(
		partition.document,
		{ wallId, kind: 'door', offset: 1.9, width: 1.2, height: 2.2, sillHeight: 0 },
		freshCapture(),
		levelId
	);
	if (doorway.kind !== 'success') throw new Error(`door: ${JSON.stringify(doorway.rejection)}`);
	return { layout: doorway.document, wallId };
}

function add(a: readonly [number, number, number], b: readonly [number, number, number]) {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

const seeds = [];
for (const backend of ['webgpu', 'webgl2']) {
	for (const fixture of FIXTURES) {
		const username = `p6a${fixture.key}${backend}${Date.now().toString(36)}`;
		const projectId = randomUUID();
		const { layout, wallId } = layoutWithDoorway();
		const catalogue = shippedModelResourceEntry(fixture.assetId);
		if (catalogue === null) throw new Error(`no shipped pin for ${fixture.assetId}`);
		const emitterPosition = add(fixture.position, fixture.anchor) as [number, number, number];
		// The Spot sits beyond the far wall corner and aims through the doorway,
		// grazing its edge so the wall occludes part of the floor at some angles.
		const spotPosition = [6.2, 2.1, 3.3] as const;
		const spotTarget = [2.0, 0, 1.2] as const;
		const spot: SceneLightEntity = {
			kind: 'light',
			id: 'spot-353a',
			name: '353-A Spot',
			light: 'spot',
			position: [...spotPosition],
			rotation: rotationForLightDirection([
				spotTarget[0] - spotPosition[0],
				spotTarget[1] - spotPosition[1],
				spotTarget[2] - spotPosition[2]
			]),
			color: '#ffd6a5',
			intensity: Math.PI * 4,
			range: 6,
			angle: (33.9 * Math.PI) / 180,
			penumbra: 0,
			castShadow: true
		};
		const emitter: SceneLightEntity = {
			kind: 'light',
			id: `${fixture.key}-emitter`,
			name: `${fixture.name} emitter`,
			light: 'point',
			position: emitterPosition,
			rotation: [0, 0, 0],
			color: '#ffd6a5',
			intensity: Math.PI,
			range: 6,
			castShadow: true
		};
		const entities: SceneEntity[] = [
			{
				kind: 'model',
				id: `${fixture.key}-body`,
				name: fixture.name,
				assetId: fixture.assetId,
				fallback: 'lamp',
				position: [...fixture.position],
				rotation: [0, 0, 0]
			},
			emitter,
			spot
		];
		const camera = {
			formatVersion: CAMERA_UNIT_FORMAT_VERSION,
			views: [
				{
					id: 'view-353a',
					label: 'Gallery view',
					eye: [2.1, 1.65, 3.5] as [number, number, number],
					target: [2.2, 0.9, 1.1] as [number, number, number],
					fov: 58,
					connectedViewIds: []
				}
			],
			connections: []
		};
		const experience = {
			formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION,
			experiences: [
				{
					id: 'experience-353a',
					label: '353-A gallery',
					entryGuideId: null,
					welcome: null,
					presentations: [
						{
							id: 'presentation-353a',
							label: 'Gallery view',
							views: [{ viewId: 'view-353a' }],
							subject: null,
							text: null,
							explorable: true
						}
					],
					stops: [],
					guides: [],
					detours: []
				}
			]
		};
		const project = await createUnitProject({
			id: projectId,
			name: `P6 #353-A ${fixture.name} (${backend})`,
			layout,
			scene: {
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				textures: [],
				materials: [],
				entities,
				environment: { sky: skyFromPreset('daylight', 40) }
			},
			camera,
			experience,
			resources: { formatVersion: 12, resources: [catalogue.resource] }
		});

		const register = await fetch(`${api}/auth/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', Origin: editor },
			body: JSON.stringify({ username, password })
		});
		if (!register.ok) throw new Error(`register ${register.status}: ${await register.text()}`);
		const cookie = register.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');

		const canonicalJson = serializeProjectEnvelope(project);
		const capture = {
			protocol: SAVE_ACCEPTED_SOURCE_VERSION,
			projectId,
			operationId: `p6-353a-${randomUUID()}`,
			precondition: { kind: 'create-only' },
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			acceptedRevision: project.acceptedRevision,
			sourceContentId: await computeEnvelopeSourceContentId(project),
			canonicalJson
		};
		const save = await fetch(`${api}/projects/${encodeURIComponent(projectId)}`, {
			method: 'PUT',
			headers: {
				'content-type': 'application/json',
				Accept: 'application/json',
				Origin: editor,
				Cookie: cookie
			},
			body: JSON.stringify({ contentIdentityScheme: SAVE_CONTENT_IDENTITY_SCHEME, capture })
		});
		if (!save.ok) throw new Error(`save ${save.status}: ${await save.text()}`);
		seeds.push({
			backend,
			fixture: fixture.key,
			fixtureName: fixture.name,
			assetId: fixture.assetId,
			emitterName: `${fixture.name} emitter`,
			projectId,
			username,
			password,
			editor,
			layoutWallId: wallId
		});
	}
}
writeFileSync('/tmp/p6-353a-seeds.json', JSON.stringify(seeds, null, 2));
console.log(JSON.stringify(seeds.map(({ backend, fixture, projectId, username }) => ({ backend, fixture, projectId, username })), null, 2));
