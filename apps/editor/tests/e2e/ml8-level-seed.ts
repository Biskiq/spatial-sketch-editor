/**
 * ML8 browser fixture seeder: an admitted Room project for the Level journeys.
 *
 * It stays under tests and builds the Layout through the real planners
 * (`storey`'s wall chain and Room, `Add a floor above`), so what the editor
 * opens is what a creator would have authored. Two fixtures:
 *
 * - `ml8-room`: one storey, a 12 × 4 m Room, two benches on its floor. The
 *   Room Card's `Add a floor above`, navigation and Delete start here.
 * - `ml8-stacked`: the same storey with `Add a floor above` applied (Level at
 *   3.25 m on a 0.25 m slab) and two benches resting on the new floor beside
 *   one on Ground. Elevation-with-carry and `Reveal interior` start here.
 *
 * `ml8SaveBody` returns the create-only body for `PUT /projects/<id>`, the same
 * save route the application and the x-fixture seeder use. Run it as a script
 * to print one body: `npx vite-node tests/e2e/ml8-level-seed.ts -- <name> <id>`.
 */
import { compileLayoutDocumentFreshly } from '@portfolio/layout-core/geometry';
import { planAddFloorAbove } from '@portfolio/layout-core/level';
import type { LayoutDocument } from '@portfolio/layout-core/wall';
import type { SceneEntity } from '@portfolio/project-model/scene';
import {
	SAVE_ACCEPTED_SOURCE_VERSION,
	SAVE_CONTENT_IDENTITY_SCHEME,
	type SaveAcceptedSource
} from '@portfolio/project-model/save';
import {
	computeEnvelopeSourceContentId,
	normalizeUnitEnvelope,
	replaceUnitData,
	serializeProjectEnvelope,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	type ProjectEnvelope
} from '@portfolio/project-model/units';
import { createUnitProject } from '../lib/authoring/__fixtures__/unit-envelope-fixtures';
import { storey } from '../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

export type Ml8FixtureName = 'ml8-room' | 'ml8-stacked';

function bench(id: string, name: string, [x, base, z]: readonly number[]): SceneEntity {
	return {
		id,
		name,
		kind: 'primitive',
		primitive: 'box',
		dimensions: { width: 1.2, height: 0.45, depth: 0.4 },
		position: [x!, base! + 0.225, z!],
		rotation: [0, 0, 0],
		materialId: 'plaster-warm',
		castShadow: true,
		receiveShadow: true
	} as unknown as SceneEntity;
}

function layoutOf(name: Ml8FixtureName): { layout: LayoutDocument; upper: number | null } {
	const ground = storey('ground', 0, 3);
	const named: LayoutDocument = {
		...ground,
		levels: ground.levels.map((level) => ({ ...level, name: 'Ground' })),
		rooms: ground.rooms.map((room) => ({ ...room, name: 'Hall' }))
	};
	if (name === 'ml8-room') return { layout: named, upper: null };
	const raised = planAddFloorAbove(
		named,
		compileLayoutDocumentFreshly(named).geometry,
		{ roomId: named.rooms[0]!.id },
		captureFor('ml8-browser-floor')
	);
	if (raised.kind !== 'planned') throw new Error(raised.message);
	const level = raised.document.levels.find(({ id }) => id === raised.levelId)!;
	return { layout: raised.document, upper: level.elevation };
}

export async function buildMl8Project(
	name: Ml8FixtureName,
	projectId: string
): Promise<ProjectEnvelope> {
	const { layout, upper } = layoutOf(name);
	const project = await createUnitProject({ id: projectId, name: `ML8 ${name}` });
	const withLayout = replaceUnitData(project, 'layout', layout as never);
	const scene = withLayout.units.scene.data;
	const entities = [
		bench('ml8-ground-bench', 'Ground bench', [3, 0, 2]),
		...(upper === null
			? [bench('ml8-ground-bench-2', 'Window bench', [9, 0, 2])]
			: [
					bench('ml8-upper-bench', 'Upper bench', [3, upper, 2]),
					bench('ml8-upper-bench-2', 'Reading bench', [9, upper, 2])
				])
	];
	return normalizeUnitEnvelope(
		replaceUnitData(withLayout, 'scene', { ...scene, entities: [...scene.entities, ...entities] })
	);
}

/** The create-only save body for `PUT /projects/<projectId>`. */
export async function ml8SaveBody(name: Ml8FixtureName, projectId: string) {
	const project = await buildMl8Project(name, projectId);
	const capture: SaveAcceptedSource = {
		protocol: SAVE_ACCEPTED_SOURCE_VERSION,
		projectId,
		operationId: `ml8-seed-${projectId}`,
		precondition: { kind: 'create-only' },
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
		acceptedRevision: project.acceptedRevision,
		sourceContentId: await computeEnvelopeSourceContentId(project),
		canonicalJson: serializeProjectEnvelope(project)
	};
	return { contentIdentityScheme: SAVE_CONTENT_IDENTITY_SCHEME, capture };
}

const [, , ...args] = process.argv;
const cli = args.filter((arg) => arg !== '--');
if (cli.length === 2 && (cli[0] === 'ml8-room' || cli[0] === 'ml8-stacked')) {
	process.stdout.write(JSON.stringify(await ml8SaveBody(cli[0], cli[1]!)));
}
