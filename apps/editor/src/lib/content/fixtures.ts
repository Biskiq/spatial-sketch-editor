/**
 * T2 D8c.2 — the curated fixture catalogue.
 *
 * A curated fixture is one ordinary catalogue model grouped with one ordinary
 * Scene light, posed in the production asset frame. The production GLB pivot is
 * the mount datum (canopy top centre), so the model sits at the template origin
 * and the emitter anchor is the accepted D8c.1 probe anchor translated by the
 * source mount datum. No frame, relation or template reference is stored in a
 * Scene; D8d arms a placement with this template and `place-group-copy` installs
 * ordinary entities.
 *
 * Only fixtures that P7 qualified ship: both are ceiling pendants. The wall
 * origin stays supported by D8b/D8p and is exercised by the generic session
 * tests; no wall fixture is listed here until one qualifies (E17/P7).
 */
import type { GroupTemplate } from '@portfolio/project-model/scene-planning';
import type { CuratedFixtureVerification } from '$lib/content/fixture-verifications';
import { CURATED_FIXTURE_VERIFICATIONS } from '$lib/content/fixture-verifications';

export type CuratedFixtureProvenance = {
	readonly work: string;
	readonly creator: string;
	readonly source: 'Poly Haven';
	readonly sourceUrl: string;
	readonly licence: 'CC0-1.0';
	/** `assets-source/licenses/<file>` in the sofa-03 layout. */
	readonly record: string;
};

export type CuratedFixture = {
	/** The shipped asset id; the Library tile and the group name derive from it. */
	readonly id: string;
	readonly label: string;
	readonly summary: string;
	readonly mount: 'ceiling' | 'wall';
	/** Exactly one model member and one light member, in the mount frame. */
	readonly template: GroupTemplate;
	readonly provenance: CuratedFixtureProvenance;
};

function verification(assetId: string): CuratedFixtureVerification {
	const record = CURATED_FIXTURE_VERIFICATIONS.find((candidate) => candidate.assetId === assetId);
	if (record === undefined) throw new Error(`No qualified fixture verification for ${assetId}`);
	return record;
}

function fixture(
	id: string,
	label: string,
	summary: string,
	provenance: CuratedFixtureProvenance,
): CuratedFixture {
	const record = verification(id);
	// A wall fixture is admitted the same way once its own requalification
	// record ships. Until then `CURATED_FIXTURE_VERIFICATIONS` contains no
	// wall entry, so nothing is offered and the mount stays visibly
	// unavailable (E17/P7). The admission is per record, never relaxed here.
	if (record.emitter.light !== 'point') {
		throw new Error(`${id} qualified with a ${record.emitter.light} emitter, not a point emitter`);
	}
	return {
		id,
		label,
		summary,
		mount: record.mount,
		template: {
			name: label,
			members: [
				{
					kind: 'model',
					name: label,
					assetId: id,
					fallback: 'lamp',
					position: [0, 0, 0],
					rotation: [0, 0, 0],
					// P7: the qualified receiver follows this template's Point member.
					// Placement maps the index onto the id that copy allocates, so two
					// placements (or two copies) never share an emitter.
					fixtureGlowEmitterMemberIndex: 1,
				},
				{
					kind: 'light',
					name: `${label} Emitter`,
					light: 'point',
					color: record.emitter.color,
					intensity: record.emitter.intensity,
					castShadow: record.emitter.castShadow,
					position: [...record.emitterAnchor],
					rotation: [0, 0, 0],
					range: record.emitter.range,
				},
			],
		},
		provenance,
	};
}

/** The qualified fixture set, append-only by id. Both entries are ceiling mounts. */
export const CURATED_FIXTURES: readonly CuratedFixture[] = [
	fixture(
		'fixture-hanging-industrial',
		'Hanging Industrial Lamp',
		'A deep enamel shade over one warm bulb, hung from its canopy.',
		{
			work: 'Hanging Industrial Lamp',
			creator: 'Kuutti Siitonen',
			source: 'Poly Haven',
			sourceUrl: 'https://polyhaven.com/a/hanging_industrial_lamp',
			licence: 'CC0-1.0',
			record: 'assets-source/licenses/fixture-hanging-industrial.md',
		},
	),
	fixture(
		'fixture-lantern-chandelier-01',
		'Lantern Chandelier 01',
		'A brass lantern with patterned glass panes around one warm bulb.',
		{
			work: 'Lantern Chandelier 01',
			creator: 'Kirill Sannikov',
			source: 'Poly Haven',
			sourceUrl: 'https://polyhaven.com/a/lantern_chandelier_01',
			licence: 'CC0-1.0',
			record: 'assets-source/licenses/fixture-lantern-chandelier-01.md',
		},
	),
	fixture(
		'fixture-modern-ceiling-lamp-01',
		'Modern Ceiling Lamp 01',
		'A frosted opal glass globe on a dark spun-metal stem.',
		{
			work: 'Modern Ceiling Lamp 01',
			creator: 'James Ray Cock',
			source: 'Poly Haven',
			sourceUrl: 'https://polyhaven.com/a/modern_ceiling_lamp_01',
			licence: 'CC0-1.0',
			record: 'assets-source/licenses/fixture-modern-ceiling-lamp-01.md',
		},
	),
];

const byId = new Map(CURATED_FIXTURES.map((entry) => [entry.id, entry]));

export function getCuratedFixture(id: string): CuratedFixture | undefined {
	return byId.get(id);
}

export function curatedFixtureIds(): readonly string[] {
	return CURATED_FIXTURES.map((entry) => entry.id);
}
