/**
 * T2 P8 — fixture requalification intake.
 *
 * The two shipped production records are requalified from their own measured
 * facts and must reproduce the shipped verification exactly. A candidate over
 * a D8 budget, under a non-CC0 licence, with baked emission, or without a
 * measured candidate stays deferred/unavailable and outside the catalogue.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CURATED_FIXTURES } from '$lib/content/fixtures';
import {
	CURATED_FIXTURE_VERIFICATIONS,
	curatedFixtureVerification,
} from '$lib/content/fixture-verifications';
import {
	requalifyFixtureCandidate,
	requalifyFixtureCatalogue,
	type FixtureCandidate,
	type FixtureCandidateProduction,
} from '$lib/content/fixture-requalification';

const EDITOR_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RECORD_PATH = resolve(EDITOR_ROOT, 'assets-source/models/fixtures-production.json');
const MANIFEST_PATH = resolve(EDITOR_ROOT, 'assets-source/models/fixtures-acquisition-manifest.json');

type Record = {
	readonly formatVersion: number;
	readonly fixtures: readonly FixtureCandidateProduction[];
};
type Manifest = {
	readonly fixtures: readonly {
		readonly assetId: string;
		readonly rights: string;
		readonly licence: string;
		readonly sourcePage: string;
		readonly licenceRecord: string;
	}[];
};

const records = (JSON.parse(readFileSync(RECORD_PATH, 'utf8')) as Record).fixtures;
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest;

function candidateFor(record: FixtureCandidateProduction): FixtureCandidate {
	const verification = curatedFixtureVerification(record.id);
	const provenance = manifest.fixtures.find((entry) => entry.assetId === record.id);
	if (verification === undefined || provenance === undefined) {
		throw new Error(`${record.id} is missing its verification or provenance`);
	}
	return {
		production: record,
		provenance: {
			work: record.label,
			creator: 'Poly Haven',
			source: 'Poly Haven',
			sourceUrl: provenance.sourcePage,
			licence: 'CC0-1.0',
			record: provenance.licenceRecord,
			rights: 'A',
		},
		footprintOutline: verification.footprint.outline,
		emitterAnchor: record.emitterAnchor,
		mountDatum: record.mountDatum,
		emissionRecipe: record.qualifiedDerivative.variant as FixtureCandidate['emissionRecipe'],
	};
}

describe('fixture requalification — shipped controls', () => {
	it('admits both shipped controls and reproduces their verified facts exactly', () => {
		expect(records.map((record) => record.id)).toEqual(
			CURATED_FIXTURES.map((fixture) => fixture.id),
		);
		for (const record of records) {
			const verdict = requalifyFixtureCandidate(candidateFor(record));
			expect(verdict.kind, record.id).toBe('admitted');
			if (verdict.kind !== 'admitted') continue;
			const shipped = curatedFixtureVerification(record.id);
			expect(verdict.verification).toEqual(shipped);
			expect(verdict.coverageMeters2).toBeGreaterThan(0);
		}
	});

	it('keeps the catalogue append-only and outside every unqualified candidate', () => {
		const ids = CURATED_FIXTURES.map((fixture) => fixture.id);
		expect(ids).toEqual([
			'fixture-hanging-industrial',
			'fixture-lantern-chandelier-01',
			'fixture-modern-ceiling-lamp-01',
		]);
		expect(ids.some((id) => /sconce/i.test(id))).toBe(false);
		expect(CURATED_FIXTURE_VERIFICATIONS).toHaveLength(3);
	});

	it('reports no candidate as unavailable instead of inventing one', () => {
		const verdicts = requalifyFixtureCatalogue(records, []);
		expect(verdicts).toHaveLength(3);
		for (const entry of verdicts) {
			expect(entry.verdict).toMatchObject({ kind: 'unavailable', code: 'no-candidate' });
		}
	});
});

describe('fixture requalification — refusals', () => {
	it('defers a candidate over the D8 triangle budget', () => {
		const record = records[0]!;
		const verdict = requalifyFixtureCandidate({
			...candidateFor(record),
			production: { ...record, triangles: 15_001 },
		});
		expect(verdict).toMatchObject({ kind: 'deferred', code: 'triangle-budget' });
	});

	it('refuses baked emission even when every budget passes', () => {
		const verdict = requalifyFixtureCandidate({
			...candidateFor(records[0]!),
			emissionRecipe: 'baked',
		});
		expect(verdict).toMatchObject({ kind: 'unavailable', code: 'baked-emission' });
	});

	it('refuses a baked production derivative even when the candidate claims a strip', () => {
		const candidate = candidateFor(records[0]!);
		const verdict = requalifyFixtureCandidate({
			...candidate,
			production: {
				...candidate.production,
				qualifiedDerivative: { ...candidate.production.qualifiedDerivative, variant: 'baked' },
			},
		});
		expect(verdict).toMatchObject({ kind: 'unavailable', code: 'baked-emission' });
	});

	it('refuses a non-CC0 source before geometry or budgets', () => {
		const candidate = candidateFor(records[0]!);
		const verdict = requalifyFixtureCandidate({
			...candidate,
			provenance: { ...candidate.provenance, licence: 'CC-BY-4.0' },
		} as unknown as FixtureCandidate);
		expect(verdict).toMatchObject({ kind: 'unavailable', code: 'licence-not-admitted' });
	});

	it('defers measured facts that disagree with the record', () => {
		const candidate = candidateFor(records[0]!);
		const verdict = requalifyFixtureCandidate({
			...candidate,
			mountDatum: [0.01, 0, 0],
		});
		expect(verdict).toMatchObject({ kind: 'deferred', code: 'contact-mismatch' });
	});
});
