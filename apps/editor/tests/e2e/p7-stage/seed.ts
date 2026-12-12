#!/usr/bin/env node
/**
 * P7 Stage acceptance seed.
 *
 * One project per backend with every optical witness the bounded driver needs:
 * a Cutout colour carrier (verified RGBA on disk), authored Glow on a native
 * primitive, a native Form and a Layout Wall (one shared Finish), two independently
 * linked shipped fixtures plus one unlinked copy of the same GLB, a plain
 * material neighbour, and a legacy transparent Artwork image.
 *
 * The material resources, texture pin and Artwork asset are written through the
 * real asset routes; nothing here fabricates a channel count. The carrier's
 * alpha is a byte fact the Stage will verify when it loads the image.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import sharp from 'sharp';
import {
	MATERIAL_CAPABILITY,
	readRecipe,
	recipeHash,
	type Hash,
	type Recipe,
} from '@portfolio/project-model/materials';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	computeEnvelopeSourceContentId,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	serializeProjectEnvelope,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	type DependencyLockEntry,
} from '@portfolio/project-model/units';
import {
	SAVE_ACCEPTED_SOURCE_VERSION,
	SAVE_CONTENT_IDENTITY_SCHEME,
} from '@portfolio/project-model/save';
import { shippedModelResourceEntry } from '@portfolio/project-model/scene-planning';
import { surfaceKey } from '@portfolio/layout-core/plan';
import type {
	SceneEntity,
	SceneFormEntity,
	SceneMaterialInstance,
	SceneTextureAsset,
} from '@portfolio/project-model/scene';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { twoRoomDocument } from '../../lib/layout/__fixtures__/two-room-fixture';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';

const stack = JSON.parse(
	(await import('node:fs')).readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'),
);
const editor = `http://localhost:${stack.ports.editor}`;
const api = `http://localhost:${stack.ports.api}`;
/** Assignment-local Align on the shared Glow wall side; run.mjs reads it back. */
const GLOW_WALL_ALIGNMENT = { scale: 2, angle: 0.5, offsetMeters: [0.25, -0.5] as [number, number] };

type UploadedImage = { assetId: string; hash: Hash; mime: string; size: number; width: number; height: number };

function pngBytes(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]) {
	const raw = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const [r, g, b, a] = pixel(x, y);
			const at = (y * width + x) * 4;
			raw[at] = r;
			raw[at + 1] = g;
			raw[at + 2] = b;
			raw[at + 3] = a;
		}
	}
	return sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** A verified three-channel PNG: the ineligible Cutout carrier witness. */
function rgbBytes(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]) {
	const raw = Buffer.alloc(width * height * 3);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const [r, g, b] = pixel(x, y);
			const at = (y * width + x) * 3;
			raw[at] = r;
			raw[at + 1] = g;
			raw[at + 2] = b;
		}
	}
	return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function main() {
	const carrier = await pngBytes(128, 128, (x, y) => {
		const inside = ((x - 64) ** 2 + (y - 64) ** 2) <= 56 ** 2;
		const checker = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0;
		return inside ? [checker ? 224 : 196, checker ? 92 : 44, checker ? 40 : 24, 255] : [0, 0, 0, 0];
	});
	const artwork = await pngBytes(96, 120, (x, y) => {
		const bar = Math.abs(x - y * 0.8) < 9 || Math.abs(x - (96 - y * 0.8)) < 9;
		return bar ? [36, 92, 156, 210] : [0, 0, 0, 0];
	});
	const rgbOnly = await rgbBytes(64, 64, (x, y) =>
		(Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0 ? [52, 120, 72] : [188, 206, 114],
	);

	const seeds = [];
	for (const backend of ['webgpu', 'webgl2']) {
		// Manual-auth stack: the seeded account is a real local registration, and
		// the browser signs into the same one through the ordinary login form.
		const username = `p7${backend}${Date.now().toString(36)}`;
		const password = `p7-${backend}-${randomUUID()}`;
		const projectId = randomUUID();
		const register = await fetch(`${api}/auth/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', Origin: editor },
			body: JSON.stringify({ username, password }),
		});
		if (!register.ok) throw new Error(`register ${register.status}: ${await register.text()}`);
		const cookie = register.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
		const headers = { Origin: editor, Cookie: cookie, Accept: 'application/json' };

		// Assets are project-scoped, so the empty project exists before the first
		// reservation. The final capture then writes against that saved base.
		const initial = await createUnitProject({
			id: projectId,
			name: `P7 optical acceptance (${backend})`,
		});
		const initialCapture = {
			protocol: SAVE_ACCEPTED_SOURCE_VERSION,
			projectId,
			operationId: `p7-seed-base-${randomUUID()}`,
			precondition: { kind: 'create-only' as const },
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			acceptedRevision: initial.acceptedRevision,
			sourceContentId: await computeEnvelopeSourceContentId(initial),
			canonicalJson: serializeProjectEnvelope(initial),
		};
		const initialSave = await fetch(`${api}/projects/${encodeURIComponent(projectId)}`, {
			method: 'PUT',
			headers: { ...headers, 'content-type': 'application/json' },
			body: JSON.stringify({ contentIdentityScheme: SAVE_CONTENT_IDENTITY_SCHEME, capture: initialCapture }),
		});
		if (!initialSave.ok) throw new Error(`base save ${initialSave.status}: ${await initialSave.text()}`);
		const baseToken = ((await initialSave.json()) as { savedBaseToken: string }).savedBaseToken;

					const upload = async (
				name: string,
				bytes: Buffer,
				width: number,
				height: number,
			): Promise<UploadedImage> => {
			const reserved = await fetch(`${api}/projects/${encodeURIComponent(projectId)}/assets`, {
				method: 'POST',
				headers: { ...headers, 'content-type': 'application/json' },
				body: JSON.stringify({ name }),
			});
			if (!reserved.ok) throw new Error(`reserve ${reserved.status}: ${await reserved.text()}`);
			const row = (await reserved.json()) as { id: string };
			const uploaded = await fetch(
				`${api}/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(row.id)}/content`,
				{
					method: 'PUT',
					headers: { ...headers, 'content-type': 'application/octet-stream' },
					body: bytes.buffer.slice(
						bytes.byteOffset,
						bytes.byteOffset + bytes.byteLength,
					) as ArrayBuffer,
				},
			);
			if (!uploaded.ok) throw new Error(`upload ${uploaded.status}: ${await uploaded.text()}`);
			const metadata = (await uploaded.json()) as { sha256: string; mime: string; byteSize: number };
			return {
				assetId: row.id,
				hash: metadata.sha256 as Hash,
				mime: metadata.mime,
				size: metadata.byteSize,
				width,
				height,
			};
		};

		const carrierImage = await upload('carrier', carrier, 128, 128);
		const artworkImage = await upload('artwork-transparent', artwork, 96, 120);
		const rgbImage = await upload('rgb-only', rgbOnly, 64, 64);

		const recipe = (input: unknown): Recipe => {
			const read = readRecipe(input);
			if (!read.success) throw new Error(JSON.stringify(read.issues));
			return read.recipe;
		};
		const mapping = { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] } as const;
		const common = {
			color: '#f0e6d8',
			roughness: 0.55,
			metalness: 0,
			occlusionStrength: 1,
			normalScale: 1,
			mapping,
			maps: {},
		};
		const glowRecipe = recipe({
			profile: 'pbr-glow/v1',
			...common,
			emissionColor: '#ff7a36',
			emissionStrength: 0.7,
		});
		const glowZeroRecipe = recipe({
			profile: 'pbr-glow/v1',
			...common,
			emissionColor: '#ff7a36',
			emissionStrength: 0,
		});
		const cutoutRecipe = recipe({
			profile: 'pbr-cutout/v1',
			...common,
			color: '#ffffff',
			maps: { color: { image: carrierImage.hash } },
			alphaCutoff: 0.5,
		});
		const plainRecipe = recipe({ profile: 'pbr-metallic-roughness/v1', ...common });
		const rgbRecipe = recipe({
			profile: 'pbr-metallic-roughness/v1',
			...common,
			color: '#ffffff',
			maps: { color: { image: rgbImage.hash } },
		});
		const [glowId, glowZeroId, cutoutId, plainId, rgbId] = await Promise.all([
			recipeHash(glowRecipe),
			recipeHash(glowZeroRecipe),
			recipeHash(cutoutRecipe),
			recipeHash(plainRecipe),
			recipeHash(rgbRecipe),
		]);
		const materialResource = (id: Hash, value: Recipe, images: { hash: Hash; assetId: string }[]) => ({
			kind: 'material' as const,
			id,
			contentRevision: id,
			pin: null,
			unresolved: null,
			material: {
				recipe: value,
				images: images.map((image) => ({
					hash: image.hash,
					source: { textureId: image.assetId },
				})),
			},
		});
		const materials: SceneMaterialInstance[] = [
			{ id: 'finish-glow', name: 'Ember Glow', base: { material: glowId }, overrides: { roughness: 0.4 } },
			{ id: 'finish-glow-zero', name: 'Ember Glow (zero)', base: { material: glowZeroId }, overrides: { roughness: 0.4 } },
			{ id: 'finish-cutout', name: 'Carrier Cutout', base: { material: cutoutId }, overrides: { roughness: 0.45 } },
			{ id: 'finish-cutout-floor', name: 'Carrier Cutout (floor)', base: { material: cutoutId }, overrides: { roughness: 0.45 } },
			{ id: 'finish-plain', name: 'Plain plaster', base: { material: plainId }, overrides: { roughness: 0.6 } },
			{ id: 'finish-rgb', name: 'RGB-only Panel', base: { material: rgbId } },
		];
		const textures: SceneTextureAsset[] = [
			{ id: carrierImage.assetId, name: 'Carrier alpha', uri: `/project-assets/${carrierImage.assetId}` },
			{ id: rgbImage.assetId, name: 'RGB only', uri: `/project-assets/${rgbImage.assetId}` },
		];

		const layout = twoRoomDocument();
		const geometry = compileWallFirstLayoutGeometry(layout).geometry;
		if (geometry.bounds === null) throw new Error('seed layout has no bounds');
		// Both Rooms are closed; the optical witnesses live in the first one so the
		// default camera and Preview view frame them, not the wall between Rooms.
		const center: [number, number] = [3, 2];
		const wallId = geometry.walls[0]!.wallId;
		// The north wall of the first Room (z = 4) is the opposite interior face.
		const oppositeWallId = geometry.walls[4]!.wallId;
		const roomId = geometry.rooms[0]!.roomId;

		const form: SceneFormEntity = {
			kind: 'form',
			id: 'authored-glow-form',
			name: 'Authored Glow Form',
			form: {
				generator: {
					kind: 'extrude',
					plane: 'plan',
					outline: [
						{ key: 1, u: -0.28, v: -0.18, smooth: false },
						{ key: 2, u: 0.28, v: -0.18, smooth: false },
						{ key: 3, u: 0.18, v: 0.2, smooth: true },
						{ key: 4, u: -0.2, v: 0.16, smooth: true },
					],
					extent: 0.32,
					holes: []
					},
				scale: [1, 1, 1],
				nextKey: 5,
			},
			materialId: 'plaster-warm',
			materialInstanceId: 'finish-glow',
			castShadow: true,
			receiveShadow: true,
							position: [center[0] + 1.4, 0.9, center[1] - 0.2],
			rotation: [0, 0.4, 0],
		};
		const entities: SceneEntity[] = [
			{
				kind: 'primitive',
				primitive: 'box',
				id: 'cutout-box',
				name: 'Cutout Carrier Box',
				dimensions: { width: 0.8, height: 0.8, depth: 0.8 },
				materialId: 'plaster-warm',
				materialInstanceId: 'finish-cutout',
				castShadow: true,
				receiveShadow: true,
				position: [center[0] - 1.6, 0.45, center[1] - 0.2],
				rotation: [0, 0.3, 0],
			},
			{
				kind: 'primitive',
				primitive: 'box',
				id: 'glow-box',
				name: 'Authored Glow Box',
				dimensions: { width: 0.7, height: 0.7, depth: 0.7 },
				materialId: 'plaster-warm',
				materialInstanceId: 'finish-glow',
				castShadow: true,
				receiveShadow: true,
				position: [center[0] - 0.6, 0.4, center[1] - 0.1],
				rotation: [0, -0.25, 0],
			},
			{
				kind: 'primitive',
				primitive: 'box',
				id: 'glow-zero-box',
				name: 'Authored Glow Zero Box',
				dimensions: { width: 0.55, height: 0.55, depth: 0.55 },
				materialId: 'plaster-warm',
				materialInstanceId: 'finish-glow-zero',
				castShadow: true,
				receiveShadow: true,
				position: [center[0] + 0.4, 0.31, center[1] - 0.1],
				rotation: [0, 0.2, 0],
			},
			{
				kind: 'primitive',
				primitive: 'box',
				id: 'rgb-only-box',
				name: 'RGB-only Panel',
				dimensions: { width: 0.5, height: 0.5, depth: 0.5 },
				materialId: 'plaster-warm',
				materialInstanceId: 'finish-rgb',
				castShadow: true,
				receiveShadow: true,
				position: [center[0] + 2.7, 0.28, center[1] + 0.1],
				rotation: [0, -0.1, 0],
			},
			{
				kind: 'primitive',
				primitive: 'box',
				id: 'plain-neighbour',
				name: 'Plain Neighbour',
				dimensions: { width: 0.45, height: 0.45, depth: 0.45 },
				materialId: 'plaster-warm',
				materialInstanceId: 'finish-plain',
				castShadow: true,
				receiveShadow: true,
				position: [center[0] + 2.1, 0.25, center[1] - 0.2],
				rotation: [0, 0.1, 0],
			},
			form,
			{
				kind: 'artwork',
				id: 'legacy-artwork',
				name: 'Legacy Transparent Artwork',
				position: [center[0] - 2.65, 1.4, center[1] + 0.2],
				rotation: [0, Math.PI / 2, 0],
				source: {
					kind: 'image',
					assetId: artworkImage.assetId,
					pixelWidth: artworkImage.width,
					pixelHeight: artworkImage.height,
				},
				widthMeters: 0.6,
			},
		];

		const fixturePositions = [
			[center[0] - 1.8, 1.75, center[1] + 1.4],
			[center[0] - 0.6, 1.75, center[1] + 1.4],
			[center[0] + 1.8, 1.75, center[1] + 1.4],
			[center[0] + 0.6, 1.75, center[1] + 1.4],
		] as const;
		const fixtureResources = [];
		const clusters = [];
		for (const [index, position] of fixturePositions.entries()) {
			const catalogue = shippedModelResourceEntry('fixture-hanging-industrial');
			if (catalogue === null) throw new Error('no shipped fixture resource');
			if (index === 0) fixtureResources.push(catalogue.resource);
			const link = index < 3;
			const emitterId = `fixture-emitter-${index}`;
			entities.push({
				kind: 'model',
				id: `fixture-body-${index}`,
				name: link ? `Linked Fixture ${index + 1}` : 'Unlinked Fixture',
				assetId: 'fixture-hanging-industrial',
				fallback: 'lamp',
				position: [...position],
				rotation: [0, 0, 0],
				...(link ? { fixtureGlow: { emitterId } } : {}),
			});
			entities.push({
				kind: 'light',
				id: emitterId,
				name: `Fixture Emitter ${index + 1}`,
				light: 'point',
				position: [position[0], position[1] - 0.55, position[2]],
				rotation: [0, 0, 0],
				color: '#ffd6a5',
				intensity: index === 1 ? 0 : index === 2 ? 4 * Math.PI : Math.PI,
				range: 6,
				castShadow: false,
			});
			clusters.push({
				id: `fixture-cluster-${index}`,
				name: `Fixture ${index + 1}`,
				memberIds: [`fixture-body-${index}`, emitterId],
			});
		}

		const surfaceFinishes = [
			// One Glow Finish spans native objects and both Layout wall sides; the
			// left side carries assignment-local Align (inert on a mapless recipe,
			// so the captures are unchanged) that every revision must keep.
			{
				surface: { kind: 'wall-side' as const, wallId, side: 'left' as const },
				finish: { materialInstanceId: 'finish-glow' },
				alignment: GLOW_WALL_ALIGNMENT,
			},
			{ surface: { kind: 'wall-side' as const, wallId, side: 'right' as const }, finish: { materialInstanceId: 'finish-glow' } },
			{ surface: { kind: 'wall-side' as const, wallId: oppositeWallId, side: 'left' as const }, finish: { materialInstanceId: 'finish-glow-zero' } },
			{ surface: { kind: 'room-floor' as const, roomId }, finish: { materialInstanceId: 'finish-cutout-floor' } },
		].sort((left, right) => surfaceKey(left.surface).localeCompare(surfaceKey(right.surface)));

		const fixtureViews = fixturePositions.map((position, index) => ({
			id: `p7-view-fixture-${index}`,
			label:
				index === 0
					? 'Nominal fixture'
					: index === 1
						? 'Zero fixture'
						: index === 2
							? 'Saturation fixture'
							: 'Unlinked fixture',
			// A fixed eye for every lamp: matched captures differ only by emission.
			// Stand inside the room, past the floor objects, so the selected lamp
			// fills the frame and no foreground box blocks its diffuser.
			// Behind the floor objects: a close eyeline avoids their occlusion and
			// keeps only the selected fixture and its diffuser in frame.
			eye: [position[0], 1.0, position[2] - 1.2] as [number, number, number],
			target: [position[0], 0.55, position[2]] as [number, number, number],
			fov: 50,
			connectedViewIds: [],
		}));
		const camera = {
			formatVersion: CAMERA_UNIT_FORMAT_VERSION,
			views: [
				{
					id: 'p7-view',
					label: 'Overall optical',
					eye: [center[0], 1.5, center[1] - 1.8] as [number, number, number],
					target: [center[0], 0.65, center[1] + 1.8] as [number, number, number],
					fov: 55,
					connectedViewIds: [],
				},
				{
					id: 'p7-view-artwork',
					label: 'Legacy artwork',
					eye: [center[0] + 0.4, 1.4, center[1] + 0.2] as [number, number, number],
					target: [center[0] - 2.65, 1.4, center[1] + 0.2] as [number, number, number],
					fov: 50,
					connectedViewIds: [],
				},
				{
					id: 'p7-view-cutout',
					label: 'Cutout carrier',
					eye: [center[0] - 1.6, 0.9, center[1] - 1.6] as [number, number, number],
					target: [center[0] - 1.6, 0.45, center[1] - 0.2] as [number, number, number],
					fov: 55,
					connectedViewIds: [],
				},
				{
					id: 'p7-view-wall-glow',
					label: 'Layout Glow wall',
					eye: [center[0], 1.4, center[1] - 0.2] as [number, number, number],
					target: [center[0], 1.2, center[1] - 2] as [number, number, number],
					fov: 55,
					connectedViewIds: [],
				},
				{
					id: 'p7-view-wall-zero',
					label: 'Layout Glow zero wall',
					eye: [center[0], 1.4, center[1] + 0.2] as [number, number, number],
					target: [center[0], 1.2, center[1] + 2] as [number, number, number],
					fov: 55,
					connectedViewIds: [],
				},
				{
					id: 'p7-view-objects',
					label: 'Authored surfaces',
					eye: [center[0] + 2.3, 1.9, center[1] - 1.6] as [number, number, number],
					target: [center[0] - 0.4, 0.5, center[1] + 0.2] as [number, number, number],
					fov: 65,
					connectedViewIds: [],
				},
				...fixtureViews,
			],
			connections: [],
		};
		const experience = {
			formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION,
			experiences: [
				{
					id: 'p7-experience',
					label: 'P7 acceptance',
					entryGuideId: null,
					welcome: null,
					presentations: [
						{
							id: 'p7-presentation',
							label: 'Optical views',
							views: [
								{ viewId: 'p7-view' },
								{ viewId: 'p7-view-objects' },
								{ viewId: 'p7-view-artwork' },
								{ viewId: 'p7-view-cutout' },
								{ viewId: 'p7-view-wall-glow' },
								{ viewId: 'p7-view-wall-zero' },
								{ viewId: 'p7-view-fixture-0' },
								{ viewId: 'p7-view-fixture-1' },
								{ viewId: 'p7-view-fixture-2' },
								{ viewId: 'p7-view-fixture-3' },
							],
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
			id: projectId,
			name: `P7 optical acceptance (${backend})`,
			layout,
			camera,
			experience,
			scene: {
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				textures,
				materials,
				entities,
				clusters,
				artworkLibrary: [
					{
						assetId: artworkImage.assetId,
						name: 'Legacy transparent artwork',
						pixelWidth: artworkImage.width,
						pixelHeight: artworkImage.height,
					},
				],
				surfaceFinishes,
			},
			resources: {
				formatVersion: 10,
				resources: [
					materialResource(glowId, glowRecipe, []),
					materialResource(glowZeroId, glowZeroRecipe, []),
					materialResource(cutoutId, cutoutRecipe, [
						{ hash: carrierImage.hash, assetId: carrierImage.assetId },
					]),
					materialResource(plainId, plainRecipe, []),
					materialResource(rgbId, rgbRecipe, [
						{ hash: rgbImage.hash, assetId: rgbImage.assetId },
					]),
					{
						kind: 'texture',
						id: carrierImage.assetId,
						contentRevision: carrierImage.hash,
						pin: {
							hash: carrierImage.hash,
							mime: carrierImage.mime,
							size: carrierImage.size,
							locator: `/project-assets/${carrierImage.assetId}`,
						},
						unresolved: null,
					},
					{
						kind: 'texture',
						id: rgbImage.assetId,
						contentRevision: rgbImage.hash,
						pin: {
							hash: rgbImage.hash,
							mime: rgbImage.mime,
							size: rgbImage.size,
							locator: `/project-assets/${rgbImage.assetId}`,
						},
						unresolved: null,
					},
					...fixtureResources,
				],
			},
		});
		const lockEntries: DependencyLockEntry[] = [
			...[glowId, glowZeroId, cutoutId, plainId, rgbId].map((id): DependencyLockEntry => ({
				domain: 'resource:material',
				subjectKind: 'resource',
				subjectId: id,
				instancePath: [],
				contentRevision: id,
				requiredCapabilities: [MATERIAL_CAPABILITY],
				pin: null,
			})),
			...project.dependencyLock.entries,
		];
		const saved = {
			...project,
			acceptedRevision: { projectId, revisionId: 'revision-2' },
			dependencyLock: { formatVersion: 1 as const, entries: lockEntries },
		};
		const capture = {
			protocol: SAVE_ACCEPTED_SOURCE_VERSION,
			projectId,
			operationId: `p7-seed-final-${randomUUID()}`,
			precondition: { kind: 'expected-saved-base' as const, token: baseToken },
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			acceptedRevision: saved.acceptedRevision,
			sourceContentId: await computeEnvelopeSourceContentId(saved),
			canonicalJson: serializeProjectEnvelope(saved),
		};
		const save = await fetch(`${api}/projects/${encodeURIComponent(projectId)}`, {
			method: 'PUT',
			headers: { ...headers, 'content-type': 'application/json' },
			body: JSON.stringify({ contentIdentityScheme: SAVE_CONTENT_IDENTITY_SCHEME, capture }),
		});
		if (!save.ok) throw new Error(`save ${save.status}: ${await save.text()}`);
		seeds.push({
			backend,
			projectId,
			username,
			password,
			editor,
			wallId,
			roomId,
			carrierAssetId: carrierImage.assetId,
			artworkAssetId: artworkImage.assetId,
			rgbAssetId: rgbImage.assetId,
			glowSurfaceKey: surfaceKey({ kind: 'wall-side', wallId, side: 'left' }),
			glowWallAlignment: GLOW_WALL_ALIGNMENT,
			cutoutFloorKey: surfaceKey({ kind: 'room-floor', roomId }),
		});
	}
	writeFileSync('/tmp/p7-optical-seeds.json', JSON.stringify(seeds, null, 2));
	console.log(JSON.stringify(seeds.map(({ backend, projectId, username, wallId }) => ({ backend, projectId, username, wallId })), null, 2));
}

await main();
