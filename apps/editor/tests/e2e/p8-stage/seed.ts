#!/usr/bin/env node
/**
 * P8 Stage acceptance seed.
 *
 * One authenticated user per backend (`webgpu`, `webgl2`), each owning:
 * - Project A: two-room Layout with ceiling lids and open exterior space for
 *   deterministic refusal, placement, Undo, repeat placement, Duplicate, Save,
 *   Library ("Save to My Objects"), and cold reopen.
 * - Project B: detached empty two-room Layout for inserting the saved group
 *   from My Objects, saving, and inspecting Preview on both backends.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	computeEnvelopeSourceContentId,
	serializeProjectEnvelope,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
} from '@portfolio/project-model/units';
import {
	SAVE_ACCEPTED_SOURCE_VERSION,
	SAVE_CONTENT_IDENTITY_SCHEME,
} from '@portfolio/project-model/save';
import { twoRoomDocument } from '../../lib/layout/__fixtures__/two-room-fixture';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';

const stack = JSON.parse(
	readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'),
);
const editor = `http://localhost:${stack.ports.editor}`;
const api = `http://localhost:${stack.ports.api}`;

async function createSeedProject(input: {
	readonly api: string;
	readonly headers: Record<string, string>;
	readonly projectId: string;
	readonly name: string;
	readonly viewId: string;
	readonly viewLabel: string;
}) {
	const layout = twoRoomDocument();
	const camera = {
		formatVersion: CAMERA_UNIT_FORMAT_VERSION,
		views: [
			{
				id: input.viewId,
				label: input.viewLabel,
				eye: [3, 1.35, 3.6] as [number, number, number],
				target: [3, 2.75, 1.4] as [number, number, number],
				fov: 60,
				connectedViewIds: [],
			},
		],
		connections: [],
	};
	const experience = {
		formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION,
		experiences: [
			{
				id: `${input.viewId}-exp`,
				label: 'P8 acceptance',
				entryGuideId: null,
				welcome: null,
				presentations: [
					{
						id: `${input.viewId}-pres`,
						label: 'Ceiling fixture view',
						views: [{ viewId: input.viewId }],
						subject: null,
						text: null,
						explorable: true,
					},
				],
				stops: [],
				guides: [],
				detours: [],
			},
		],
	};
	const project = await createUnitProject({
		id: input.projectId,
		name: input.name,
		layout,
		camera,
		experience,
	});
	const capture = {
		protocol: SAVE_ACCEPTED_SOURCE_VERSION,
		projectId: input.projectId,
		operationId: `p8-seed-${randomUUID()}`,
		precondition: { kind: 'create-only' as const },
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
		acceptedRevision: project.acceptedRevision,
		sourceContentId: await computeEnvelopeSourceContentId(project),
		canonicalJson: serializeProjectEnvelope(project),
	};
	const res = await fetch(`${input.api}/projects/${encodeURIComponent(input.projectId)}`, {
		method: 'PUT',
		headers: { ...input.headers, 'content-type': 'application/json' },
		body: JSON.stringify({ contentIdentityScheme: SAVE_CONTENT_IDENTITY_SCHEME, capture }),
	});
	if (!res.ok) throw new Error(`seed project ${input.projectId} failed ${res.status}: ${await res.text()}`);
}

async function main() {
	const seeds = [];
	for (const backend of ['webgpu', 'webgl2']) {
		const username = `p8${backend}${Date.now().toString(36)}`;
		const password = `p8-${backend}-${randomUUID()}`;
		const register = await fetch(`${api}/auth/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', Origin: editor },
			body: JSON.stringify({ username, password }),
		});
		if (!register.ok) throw new Error(`register ${register.status}: ${await register.text()}`);
		const cookie = register.headers
			.getSetCookie()
			.map((value) => value.split(';')[0])
			.join('; ');
		const headers = { Origin: editor, Cookie: cookie, Accept: 'application/json' };

		const projectAId = randomUUID();
		const projectBId = randomUUID();
		await createSeedProject({
			api,
			headers,
			projectId: projectAId,
			name: `P8 Fixture Journey A (${backend})`,
			viewId: 'p8-view-a',
			viewLabel: 'Room 1 Ceiling',
		});
		await createSeedProject({
			api,
			headers,
			projectId: projectBId,
			name: `P8 Fixture Journey B (${backend})`,
			viewId: 'p8-view-b',
			viewLabel: 'Room 1 Ceiling',
		});

		seeds.push({
			backend,
			username,
			password,
			editor,
			projectAId,
			projectBId,
		});
	}
	writeFileSync('/tmp/p8-stage-seeds.json', JSON.stringify(seeds, null, 2));
	console.log(JSON.stringify(seeds.map(({ backend, username, projectAId, projectBId }) => ({ backend, username, projectAId, projectBId })), null, 2));
}

await main();
