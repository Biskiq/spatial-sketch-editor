/**
 * T2 P7 — a cutout's carrier survives Flat/Clay, its decorative RGB does not.
 *
 * Coverage is the geometry of the cut, so a Treatment that replaces every
 * appearance signal must still keep the carrier's alpha in colour, depth and
 * shadow. What it must not keep is the image's colour: the treated colour is
 * the Treatment's own. These witnesses pin the descriptor decision that
 * `finish-sampling` renders.
 */
import { describe, expect, it } from 'vitest';
import {
	readRecipe,
	type Hash,
	type LocalImage,
	type ResolvedImage,
} from '@portfolio/project-model/materials';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import {
	carrierChannelsForScene,
	sceneFinishFor,
} from '$lib/render/materials/scene-instance-material';

const HASH = `sha256-${'a'.repeat(64)}` as Hash;
const TEXTURE_ID = 'carrier';

function cutoutRecipe(): ReturnType<typeof readRecipe> {
	return readRecipe({
		profile: 'pbr-cutout/v1',
		color: '#ffffff',
		roughness: 0.5,
		metalness: 0,
		occlusionStrength: 1,
		normalScale: 1,
		mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
		maps: { color: { image: HASH } },
		alphaCutoff: 0.42,
	});
}

function documentWith(
	treatment: 'flat-colour' | 'clay' | undefined,
	carrier: boolean,
	verifiedChannels?: 3 | 4,
): RuntimeScene {
	const read = cutoutRecipe();
	if (!read.success) throw new Error(JSON.stringify(read.issues));
	const images: ResolvedImage[] = carrier
		? [
				{
					hash: HASH,
					source: { textureId: TEXTURE_ID },
					...(verifiedChannels === undefined ? {} : { channels: verifiedChannels }),
				},
			]
		: [];
	return {
		materials: [{ id: 'cut', name: 'Cut', base: { material: HASH } }],
		textures: carrier
			? [{ id: TEXTURE_ID, name: 'Carrier', uri: '/project-assets/carrier-asset' }]
			: [],
		materialIndex: {
			definitions: new Map([[HASH, read.recipe]]),
			definitionImages: new Map([[HASH, images]]),
			images,
		},
		...(treatment === undefined ? {} : { environment: { treatment } }),
	} as unknown as RuntimeScene;
}

function look(
	treatment: 'flat-colour' | 'clay' | undefined,
	carrier = true,
	channels?: 3 | 4,
) {
	const document = documentWith(treatment, carrier);
	const lookup =
		channels === undefined
			? undefined
			: carrierChannelsForScene(document, () => channels);
	return sceneFinishFor(
		document,
		{ materialInstanceId: 'cut', fallbackCatalogueId: 'plaster-warm' },
		{ kind: 'legacy', uvSets: [0, 1], normalFrameSets: [0, 1] },
		undefined,
		'native',
		lookup,
	);
}

describe('P7 — Cutout under Flat/Clay', () => {
	it('keeps the exact coverage threshold and the colour carrier', () => {
		const natural = look(undefined);
		expect(natural.material.alphaTest).toBe(0.42);
		expect(natural.material.finish?.entries.map((entry) => entry.role)).toEqual(['color']);
		expect(natural.material.finish?.carrierAlphaOnly).toBeUndefined();
	});

	it('keeps carrier alpha but not carrier RGB under Clay', () => {
		const clay = look('clay');
		expect(clay.material.color).toBe('#d6d3cd');
		expect(clay.material.alphaTest).toBe(0.42);
		expect(clay.material.finish?.carrierAlphaOnly).toBe(true);
		expect(clay.material.finish?.entries.map((entry) => entry.role)).toEqual(['color']);
		// Resource realization, not just the descriptor: the sampled carrier view
		// must reach the material store, or the box is drawn solid.
		expect(clay.textures?.views?.map((view) => view.role)).toEqual(['color']);
		expect(clay.textures?.slotUris).toEqual({});
	});

	it('keeps carrier alpha under Flat Colour too', () => {
		const flat = look('flat-colour');
		expect(flat.material.alphaTest).toBe(0.42);
		expect(flat.material.finish?.carrierAlphaOnly).toBe(true);
		expect(flat.material.roughness).toBeGreaterThanOrEqual(0.6);
		expect(flat.material.metalness).toBe(0);
		expect(flat.textures?.views?.map((view) => view.role)).toEqual(['color']);
	});

	it('falls back to opaque solid colour when the carrier cannot be acquired', () => {
		const failed = look(undefined, false);
		expect(failed.material.alphaTest).toBeUndefined();
		expect(failed.material.finish).toBeUndefined();
		expect(failed.issues.some((issue) => issue.code === 'missing-pin')).toBe(true);
	});

	it('admits a verified RGBA carrier through the production channel bridge', () => {
		const admitted = look(undefined, true, 4);
		expect(admitted.material.alphaTest).toBe(0.42);
		expect(admitted.material.finish?.entries.map((entry) => entry.role)).toEqual(['color']);
		expect(admitted.issues.map((issue) => issue.code)).not.toContain('carrier-without-alpha');
	});

	it('repairs a verified RGB carrier to solid colour with the typed issue', () => {
		const repaired = look(undefined, true, 3);
		expect(repaired.material.alphaTest).toBeUndefined();
		expect(repaired.material.finish).toBeUndefined();
		expect(repaired.textures).toBeNull();
		expect(repaired.material.color).toBe('#ffffff');
		expect(repaired.issues.map((issue) => issue.code)).toContain('carrier-without-alpha');
	});

	it('settles unknown to verified without a second image authority', () => {
		const document = documentWith(undefined, true);
		const channels = new Map<string, 3 | 4>();
		const lookup = carrierChannelsForScene(document, (assetId) =>
			channels.get(assetId) ?? null,
		);
		const target = { materialInstanceId: 'cut', fallbackCatalogueId: 'plaster-warm' as const };
		const geometry = { kind: 'legacy' as const, uvSets: [0, 1] as const, normalFrameSets: [0, 1] as const };

		// Unknown is not RGB: the unresolved carrier keeps its declared route.
		const unknown = sceneFinishFor(document, target, geometry, undefined, 'native', lookup);
		expect(unknown.material.alphaTest).toBe(0.42);
		expect(unknown.issues.map((issue) => issue.code)).not.toContain('carrier-without-alpha');

		channels.set('carrier-asset', 3);
		const rgb = sceneFinishFor(document, target, geometry, undefined, 'native', lookup);
		expect(rgb.material.alphaTest).toBeUndefined();
		expect(rgb.material.finish).toBeUndefined();
		expect(rgb.issues.map((issue) => issue.code)).toContain('carrier-without-alpha');

		// Retry replaces the bytes, the same scope verifies RGBA, and the look settles.
		channels.set('carrier-asset', 4);
		const retried = sceneFinishFor(document, target, geometry, undefined, 'native', lookup);
		expect(retried.material.alphaTest).toBe(0.42);
		expect(retried.material.finish?.entries.map((entry) => entry.role)).toEqual(['color']);
		expect(retried.issues.map((issue) => issue.code)).not.toContain('carrier-without-alpha');
	});
});

/** The unused import is intentional: the type proves the fixture shape. */
export type _LocalImage = LocalImage;
