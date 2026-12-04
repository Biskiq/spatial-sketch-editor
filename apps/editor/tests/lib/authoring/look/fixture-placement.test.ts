// @vitest-environment node
/**
 * T2 D8d — Lights › Fixtures arms the one D8p session.
 *
 * The shelf is CURATED_FIXTURES' only editor entry point: both qualified
 * ceiling pendants appear after Point and Spot, an empty inventory contributes
 * no Fixtures row (D18), and a pick arms the shared group-copy store with the
 * template verbatim and the overhead origin. Choosing either Lights door retires
 * the other placement sources, so no shape, model or older group arm can win a
 * later click.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import {
	armGroupCopy,
	clearArmedGroupCopy,
	peekArmedGroupCopy,
} from '$lib/authoring/adapters/scene/group-copy-arm';
import { armTile, armedTile } from '$lib/authoring/adapters/scene/shape/armed-tile';
import { armCuratedFixture, armShelfLight } from '$lib/authoring/look/fixture-placement';
import { lightShelf } from '$lib/authoring/look/look-authoring.svelte';
import { armedLightKind, clearArmedLight } from '$lib/authoring/look/light-tool.svelte';
import { sceneModelContactMinY } from '$lib/authoring/model-contact';
import { curatedFixtureContactMinY } from '$lib/authoring/scene/fixture-definitions';
import { CURATED_FIXTURES } from '$lib/content/fixtures';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import type { SceneEntity } from '@portfolio/project-model/scene';

const PROJECT = 'project-fixtures';

function services(projectId = PROJECT): StageAdapterServices {
	return {
		stage: {
			snapshot: () => ({ acceptedRevision: { projectId } }),
			evaluation: () => null,
			notifySurfaceChange: () => {},
			session: { task: () => null },
			closeTask: () => false,
		},
	} as unknown as StageAdapterServices;
}

afterEach(() => {
	clearArmedGroupCopy(PROJECT);
	clearArmedLight();
	armTile(PROJECT, null);
});

describe('Lights › Fixtures inventory', () => {
	it('lists both qualified ceiling fixtures after Point and Spot', () => {
		const shelf = lightShelf();
		expect(shelf.label).toBe('Lights');
		expect(shelf.entries.slice(0, 2)).toEqual([
			{ id: 'light:point', label: 'Point', summary: 'A light with no direction or beam.' },
			{ id: 'light:spot', label: 'Spot', summary: 'A cone aimed at a surface.' },
		]);
		expect(shelf.entries.slice(2)).toEqual(
			CURATED_FIXTURES.map((fixture) => ({
				id: `fixture:${fixture.id}`,
				label: fixture.label,
				summary: fixture.summary,
				group: 'Fixtures',
			})),
		);
		expect(shelf.entries.filter((entry) => entry.group === 'Fixtures')).toHaveLength(3);
	});

	it('omits the Fixtures row when the qualified inventory is empty', () => {
		const shelf = lightShelf([]);
		expect(shelf.entries.map((entry) => entry.id)).toEqual(['light:point', 'light:spot']);
		expect(shelf.entries.some((entry) => entry.group !== undefined)).toBe(false);
	});

	it('ships no wall fixture, so no tile arms the generic wall origin', () => {
		expect(CURATED_FIXTURES.some((fixture) => fixture.mount === 'wall')).toBe(false);
	});
});

describe('arming a curated fixture', () => {
	it('uses the qualified template verbatim and the overhead origin', () => {
		for (const fixture of CURATED_FIXTURES) {
			armCuratedFixture(services(), fixture);
			const armed = peekArmedGroupCopy(PROJECT);
			expect(armed?.template, fixture.id).toBe(fixture.template);
			expect(armed?.name, fixture.id).toBe(fixture.label);
			expect(armed?.origin, fixture.id).toBe('overhead');
			// The mount datum, emitter offset, calibration and Shadow default are the
			// accepted D8c.2 member records; arming copies none of them.
			expect(armed?.template.members, fixture.id).toEqual(fixture.template.members);
		}
	});

	it('retires a shape tile and a Point arm before taking the pointer', () => {
		const stage = services();
		armTile(PROJECT, 'box');
		armShelfLight(stage, 'point');
		expect(armedLightKind(PROJECT)).toBe('point');

		armCuratedFixture(stage, CURATED_FIXTURES[0]!);

		expect(armedTile(PROJECT)).toBeNull();
		expect(armedLightKind(PROJECT)).toBeNull();
		expect(peekArmedGroupCopy(PROJECT)?.name).toBe(CURATED_FIXTURES[0]!.label);
	});

	it('closes an open contributed placement task before taking the pointer', () => {
		let task: { readonly kind: string } | null = { kind: 'light-place' };
		const closeTask = vi.fn(() => {
			task = null;
			return true;
		});
		const stage = services();
		(stage.stage as unknown as { session: { task: () => typeof task }; closeTask: typeof closeTask }).session = {
			task: () => task,
		};
		(stage.stage as unknown as { closeTask: typeof closeTask }).closeTask = closeTask;

		armCuratedFixture(stage, CURATED_FIXTURES[0]!);

		expect(closeTask).toHaveBeenCalledOnce();
		expect(task).toBeNull();
		expect(peekArmedGroupCopy(PROJECT)?.name).toBe(CURATED_FIXTURES[0]!.label);
	});
});

describe('a placed fixture as an ordinary Scene object', () => {
	it('exposes its qualified contact to the shared object-contact reader', () => {
		// The group session refuses Move and Turn without a contact. A placed
		// fixture has no creator `model` resource; its admission facts live in the
		// D8c.2 verification, which must feed the same reader every other object
		// transform uses rather than a second fixture-only path.
		const envelope = {
			units: { resources: { data: { resources: [] } } },
		} as unknown as ProjectEnvelope;
		for (const fixture of CURATED_FIXTURES) {
			const entity = {
				kind: 'model',
				id: `entity-${fixture.id}`,
				name: fixture.label,
				assetId: fixture.id,
				fallback: 'lamp',
				position: [0, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			} satisfies SceneEntity;
			expect(sceneModelContactMinY(envelope, entity)).toBe(
				curatedFixtureContactMinY(fixture.id),
			);
		}
	});
});

describe('arming Point or Spot', () => {
	it('retires a fixture arm, leaving one placement source', () => {
		const stage = services();
		armCuratedFixture(stage, CURATED_FIXTURES[1]!);
		expect(peekArmedGroupCopy(PROJECT)).not.toBeNull();

		armShelfLight(stage, 'spot');

		expect(armedLightKind(PROJECT)).toBe('spot');
		expect(peekArmedGroupCopy(PROJECT)).toBeNull();
	});

	it('leaves another project\u2019s fixture arm alone', () => {
		armGroupCopy('project-other', {
			template: CURATED_FIXTURES[0]!.template,
			name: CURATED_FIXTURES[0]!.label,
			origin: 'overhead',
		});

		armShelfLight(services(), 'point');

		expect(peekArmedGroupCopy('project-other')?.name).toBe(CURATED_FIXTURES[0]!.label);
		clearArmedGroupCopy('project-other');
	});
});