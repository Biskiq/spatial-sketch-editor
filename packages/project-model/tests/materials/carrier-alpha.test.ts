/**
 * T2 P7 — a cutout's carrier must be a verified RGBA image.
 *
 * Coverage is the colour carrier's alpha, so an image whose bytes were read
 * with no alpha channel cannot be the carrier. The refusal is deliberately
 * gated on a *verified* channel fact: a build that has not inspected the bytes
 * keeps its existing route and never guesses "RGB only" from an absent fact.
 */
import { describe, expect, it } from 'vitest';
import {
	bindFinish,
	createImageIndex,
	materialImageIndex,
	qualifyAcrossTargets,
	readRecipe,
	resolveFinish,
	type Hash,
	type Recipe,
	type ResolvedImage,
	type TargetFacts,
} from '@portfolio/project-model/materials';
import { FORM_FACTS, IMAGE_HASH, IMAGE_SOURCE, MODEL_FACTS, fullRecipe } from './fixtures';

const CUTOUT_HASH = 'sha256-7894e1b6a0b5e3c0e6f6f1fbfe0e6b0f3f3c8f7a9d2e1c4b5a69788796a5b4c3' as Hash;

function cutoutRecipe(hash: Hash = CUTOUT_HASH): Recipe {
	const read = readRecipe({
		profile: 'pbr-cutout/v1',
		color: '#ffffff',
		roughness: 0.5,
		metalness: 0,
		occlusionStrength: 1,
		normalScale: 1,
		mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
		maps: { color: { image: hash } },
		alphaCutoff: 0.5,
	});
	if (!read.success) throw new Error(JSON.stringify(read.issues));
	return read.recipe;
}

function indexWithColor(channels: 1 | 2 | 3 | 4 | undefined): ResolvedImage[] {
	return [
		{
			hash: CUTOUT_HASH,
			source: { textureId: 'texture-color' },
			...(channels === undefined ? {} : { channels }),
		},
	];
}

function resolveCutout(channels: 1 | 2 | 3 | 4 | undefined) {
	return resolveFinish(
		{ material: cutoutRecipe() },
		undefined,
		undefined,
		createImageIndex(indexWithColor(channels)),
	);
}

function facts(overrides: Partial<TargetFacts> = {}): TargetFacts {
	return { ...FORM_FACTS, ...overrides };
}

describe('cutout carrier eligibility', () => {
	it('refuses a verified RGB-only carrier with the typed reason', () => {
		const binding = bindFinish(resolveCutout(3), { subject: 'form:1', facts: facts() });
		expect(binding.bound).toBeNull();
		expect(binding.issues).toContainEqual({
			code: 'carrier-without-alpha',
			path: '$.maps.color.image',
			role: 'color',
			target: 'form:1',
			action: 'Bind an RGBA base-colour image: a cutout needs its alpha carrier.',
		});
	});

	it('admits a verified RGBA carrier', () => {
		const binding = bindFinish(resolveCutout(4), { subject: 'form:1', facts: facts() });
		expect(binding.bound).not.toBeNull();
		expect(binding.issues).toEqual([]);
	});

	it('does not treat an unverified channel count as RGB-only', () => {
		const binding = bindFinish(resolveCutout(undefined), { subject: 'form:1', facts: facts() });
		expect(binding.bound).not.toBeNull();
		expect(binding.issues).toEqual([]);
	});

	it('leaves the opaque family unchanged on an RGB-only colour map', () => {
		const resolution = resolveFinish(
			{ material: fullRecipe() },
			undefined,
			undefined,
			createImageIndex([
				{ hash: IMAGE_HASH.color, source: IMAGE_SOURCE.color, channels: 3 },
				{ hash: IMAGE_HASH.normal, source: IMAGE_SOURCE.normal, channels: 3 },
				{ hash: IMAGE_HASH.orm, source: IMAGE_SOURCE.orm, channels: 3 },
			]),
		);
		const binding = bindFinish(resolution, { subject: 'form:1', facts: facts() });
		expect(binding.bound).not.toBeNull();
		expect(binding.issues).toEqual([]);
	});

	it('refuses a cutout on an imported model representation', () => {
		const binding = bindFinish(resolveCutout(4), {
			subject: 'model:1',
			facts: { ...MODEL_FACTS, representation: 'imported' },
		});
		expect(binding.bound).toBeNull();
		expect(binding.issues.map((issue) => issue.code)).toContain('unsupported-representation');
	});

	it('keeps the verified fact when a resource index is built from material images', () => {
		const resolution = resolveFinish(
			{ material: cutoutRecipe() },
			undefined,
			undefined,
			materialImageIndex(indexWithColor(3)),
		);
		const binding = bindFinish(resolution, { subject: 'form:1', facts: facts() });
		expect(binding.bound).toBeNull();
		expect(binding.issues.map((issue) => issue.code)).toContain('carrier-without-alpha');
	});

	it('reports the carrier refusal through shared-Finish qualification', () => {
		const qualification = qualifyAcrossTargets(resolveCutout(3), [
			{ subject: 'form:1', facts: facts() },
		]);
		expect(qualification.issues.map((issue) => issue.code)).toContain('carrier-without-alpha');
		expect(qualification.perTarget[0]!.issues.map((issue) => issue.code)).toContain(
			'carrier-without-alpha',
		);
	});
});
