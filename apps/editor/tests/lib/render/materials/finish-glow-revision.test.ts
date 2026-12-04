/**
 * T2 P7 — an assigned Glow revision keeps its emission owner.
 *
 * An All revision moves one Finish's base to a new immutable definition and
 * keeps the Finish id, so the Glow uniform owner (`project:<id>`) and every
 * other key input are unchanged: the surfaces update a uniform, never acquire a
 * new material. A Just this fork is a new Finish and so a distinct owner.
 */
import { describe, expect, it } from 'vitest';
import { readRecipe, type Hash, type Recipe } from '@portfolio/project-model/materials';
import type { RuntimeScene, SceneMaterialInstance } from '@portfolio/project-model/scene';
import { sceneFinishFor } from '$lib/render/materials/scene-instance-material';
import { materialKey } from '$lib/render/resources/material-descriptor';

const BEFORE = `sha256-${'b'.repeat(64)}` as Hash;
const AFTER = `sha256-${'c'.repeat(64)}` as Hash;

function glow(emissionStrength: number): Recipe {
	const read = readRecipe({
		profile: 'pbr-glow/v1',
		color: '#dddddd',
		roughness: 0.6,
		metalness: 0,
		occlusionStrength: 1,
		normalScale: 1,
		mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
		maps: {},
		emissionColor: '#ffaa00',
		emissionStrength,
	});
	if (!read.success) throw new Error(JSON.stringify(read.issues));
	return read.recipe;
}

function scene(materials: readonly SceneMaterialInstance[]): RuntimeScene {
	return {
		materials,
		textures: [],
		materialIndex: {
			definitions: new Map([
				[BEFORE, glow(0.25)],
				[AFTER, glow(0.6)],
			]),
			definitionImages: new Map([
				[BEFORE, []],
				[AFTER, []],
			]),
			images: [],
		},
	} as unknown as RuntimeScene;
}

function look(document: RuntimeScene, finishId: string) {
	return sceneFinishFor(
		document,
		{ materialInstanceId: finishId, fallbackCatalogueId: 'plaster-warm' },
		{ kind: 'legacy', uvSets: [0, 1], normalFrameSets: [0, 1] },
	).material;
}

describe('P7 — assigned Glow revision ownership', () => {
	it('keeps the material key across an in-place strength revision and changes only the emission', () => {
		const before = look(scene([{ id: 'sign', name: 'Sign', base: { material: BEFORE } }]), 'sign');
		const after = look(scene([{ id: 'sign', name: 'Sign', base: { material: AFTER } }]), 'sign');
		expect(before.glowKey).toBe('project:sign');
		expect(after.glowKey).toBe('project:sign');
		expect(materialKey(after)).toBe(materialKey(before));
		expect(after.emissiveLinear).not.toEqual(before.emissiveLinear);
		expect(after.emissiveLinear![0]).toBeGreaterThan(before.emissiveLinear![0]);
	});

	it('gives a Just this fork its own emission owner', () => {
		const document = scene([
			{ id: 'sign', name: 'Sign', base: { material: BEFORE } },
			{ id: 'sign-2', name: 'Sign 2', base: { material: AFTER } },
		]);
		const shared = look(document, 'sign');
		const fork = look(document, 'sign-2');
		expect(fork.glowKey).toBe('project:sign-2');
		expect(materialKey(fork)).not.toBe(materialKey(shared));
	});
});
