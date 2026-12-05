#!/usr/bin/env node
/**
 * Temporary P6 Stage seed: one box caster plus a Point light whose authored Reach
 * is 2,000,000 m. The card's slider is bounded, so this historical extreme can
 * only enter through the Scene-input domain and is the refusal/recovery witness.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';
import {
	computeEnvelopeSourceContentId,
	SCENE_UNIT_FORMAT_VERSION,
	serializeProjectEnvelope,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION
} from '@portfolio/project-model/units';
import {
	SAVE_ACCEPTED_SOURCE_VERSION,
	SAVE_CONTENT_IDENTITY_SCHEME
} from '@portfolio/project-model/save';
import type { SceneEntity } from '@portfolio/project-model/scene';

const stack = JSON.parse(
	(await import('node:fs')).readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'),
);
const editor = `http://localhost:${stack.ports.editor}`;
const api = `http://localhost:${stack.ports.api}`;
const password = 'p6-seed-password';

const entities: SceneEntity[] = [
	{
		kind: 'primitive',
		primitive: 'box',
		id: 'extreme-caster',
		name: 'Caster',
		dimensions: { width: 1, height: 1, depth: 1 },
		materialId: 'plaster-warm',
		castShadow: true,
		receiveShadow: true,
		position: [0, 0.5, 0],
		rotation: [0, 0, 0]
	},
	{
		kind: 'light',
		id: 'extreme-point',
		name: 'Extreme Point',
		light: 'point',
		position: [0, 3, 1.2],
		rotation: [0, 0, 0],
		color: '#ffd6a5',
		intensity: Math.PI,
		range: 2_000_000,
		castShadow: true
	}
];

const seeds = [];
for (const backend of ['webgpu', 'webgl2']) {
	const username = `p6seed${backend}${Date.now().toString(36)}`;
	const projectId = randomUUID();
	const project = await createUnitProject({
		id: projectId,
		name: `P6 extreme Reach (${backend})`,
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [],
			entities
		}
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
		operationId: `p6-seed-${randomUUID()}`,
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
	seeds.push({ backend, projectId, username, password, editor });
}
writeFileSync('/tmp/p6-extreme-seeds.json', JSON.stringify(seeds, null, 2));
console.log(JSON.stringify(seeds.map(({ backend, projectId, username }) => ({ backend, projectId, username })), null, 2));
