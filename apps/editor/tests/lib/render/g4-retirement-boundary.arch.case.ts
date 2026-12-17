/**
 * G4 Stage 1a · architectural retirement and isolation boundary.
 *
 * Enforces the approved foundation reconciliation:
 *  1. Only the reconciled five-authority foundation modules exist under
 *     `apps/editor/src/lib/render/g4/`. Every withdrawn downstream module
 *     (response, u-receiver, reconstructed, field-query, field-page-validation,
 *     overlap, operator, publication, composition-policy, protocol, lifetime,
 *     experiments) is absent from production source.
 *  2. No production route, Stage, detached Preview, worker or other render
 *     module imports `render/g4` before Stage 1 acceptance.
 *  3. No barrel (`index.ts`), no `export *`, and no renamed/re-exported
 *     withdrawn symbols survive in `render/g4`.
 *  4. Scanner self-check catches a deliberately reintroduced deep import of a
 *     retired G4 module.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	EDITOR_SRC,
	listSourceFiles,
	parseModuleSpecifiers,
} from '../../helpers/import-closure';

const G4_DIR = path.join(EDITOR_SRC, 'lib/render/g4');
const SOURCE_EXT = /\.(ts|js|mjs|svelte)$/;

const RETAINED_G4_MODULES = [
	'allocation-validation.ts',
	'allocation.ts',
	'basis-layout.ts',
	'contract.ts',
	'domain-validation.ts',
	'domain.ts',
	'forward-aperture.ts',
	'forward-emission.ts',
	'forward-executor.ts',
	'forward-receiver-resolver.ts',
	'forward-rng.ts',
	'forward-scattering.ts',
	'forward-source-admission.ts',
	'forward-surface-address.ts',
	'forward-transport.ts',
	'forward-walk-handlers.ts',
	'incident-ancestry.ts',
	'incident-history.ts',
	'incident-ledgers.ts',
	'incident-normalization.ts',
	'incident-quantity.ts',
	'incident-spectral-binding.ts',
	'measure-read.ts',
	'measure-stage.ts',
	'measure-store.ts',
	'measure-types.ts',
	'measure-uncertainty.ts',
	'moments.ts',
	'ownership-residents.ts',
	'ownership.ts',
	'path.ts',
	'payload.ts',
	'prefix.ts',
	'random-coordinates.ts',
	'replay-verify.ts',
	'reuse.ts',
	'reverse-cut.ts',
	'sampling-plan-validation.ts',
	'sampling-plan.ts',
	'snapshot.ts',
	'surface-address.ts',
	'units.ts',
].sort();

const WITHDRAWN_MODULE_STEMS = [
	'field-page-validation',
	'reconstructed',
	'reconstructed-moment-validation',
	'field-query',
	'field-query-validation',
	'response',
	'response-types',
	'response-output',
	'response-span',
	'u-receiver',
	'u-receiver-types',
	'u-receiver-geometry',
	'u-receiver-event-validation',
	'u-receiver-validation',
	'u-receiver-eval',
	'overlap',
	'operator',
	'operator-validation',
	'composition-policy',
	'publication-binding',
	'publication',
	'experiment-definitions',
	'experiments',
	'protocol',
	'protocol-lifecycle',
	'protocol-tokens',
	'lifetime',
	'lifetime-types',
	'lifetime-matrix',
	'coverage',
	'field',
	'field-range-validation',
	'source',
	'source-root',
	'source-root-schema',
	'source-root-ancestry',
	'source-root-validation',
	'replay',
	'replay-helpers',
	'randomization',
	'address',
	'tie',
	'eye-walk',
	'moment-validation',
	'allocation-types',
	'allocation-admission',
	'index',
] as const;

const FORBIDDEN_RETIRED_EXPORTS = [
	'RESPONSE_SPAN_MATRIX',
	'U_RECEIVER_MIN_STAGE_3B',
	'STAGE_2C_EXPERIMENTS',
	'STAGE_3C_EXPERIMENTS',
	'G4_LIFETIME_MATRIX',
	'ALLOCATION_FIXTURE_CONSTANTS',
	'readCompositionPolicy',
	'admitCompositionPolicy',
	'admitOperatorSolutionForPatches',
	'readOperatorLease',
	'readUReceiverStore',
	'evaluateUReceiver',
	'validateFieldPage',
	'readReconstructedField',
	'admitFieldQuery',
	'acceptLifecycleCompletion',
	'validatePurposeWorldMask',
	'replayCoverageRanges',
] as const;

const RETIRED_IMPORT_PATTERN = new RegExp(
	`(?:^|/)(?:lib/)?render/g4/(?:${WITHDRAWN_MODULE_STEMS.join('|')})(?:\\.ts)?$`,
);

function findForbiddenRetiredG4Imports(sourceText: string): string[] {
	const hits: string[] = [];
	for (const specifier of parseModuleSpecifiers(sourceText)) {
		const normalized = specifier.replace(/^\$lib\//, 'lib/');
		if (RETIRED_IMPORT_PATTERN.test(normalized)) hits.push(specifier);
	}
	return hits;
}

describe('G4 Stage 1a retirement and isolation boundary', () => {
	it('keeps only the reconciled five-authority modules under lib/render/g4', () => {
		const actual = readdirSync(G4_DIR).sort();
		expect(actual).toEqual(RETAINED_G4_MODULES);
		for (const stem of WITHDRAWN_MODULE_STEMS) {
			expect(actual).not.toContain(`${stem}.ts`);
		}
	});

	it('has zero production imports of render/g4 from editor, Stage, Preview or workers', () => {
		const externalConsumers: string[] = [];
		const retiredHits: string[] = [];
		for (const file of listSourceFiles(EDITOR_SRC)) {
			if (!SOURCE_EXT.test(file)) continue;
			const relative = path.relative(EDITOR_SRC, file).split(path.sep).join('/');
			const source = readFileSync(file, 'utf8');
			for (const hit of findForbiddenRetiredG4Imports(source))
				retiredHits.push(`${relative} -> ${hit}`);
			if (relative.startsWith('lib/render/g4/')) continue;
			for (const specifier of parseModuleSpecifiers(source)) {
				if (specifier.includes('render/g4') || /(?:^|\/)g4(?:\/|$)/.test(specifier)) {
					externalConsumers.push(`${relative} -> ${specifier}`);
				}
			}
		}
		expect(retiredHits).toEqual([]);
		expect(externalConsumers).toEqual([]);
	});

	it('contains no barrel re-exports, no export * and no withdrawn symbol exports in render/g4', () => {
		for (const file of RETAINED_G4_MODULES) {
			const content = readFileSync(path.join(G4_DIR, file), 'utf8');
			expect(content).not.toMatch(/^\s*export\s+\*/m);
			for (const forbidden of FORBIDDEN_RETIRED_EXPORTS) {
				const exportPattern = new RegExp(
					`export\\s+(?:const|function|type|class)\\s+${forbidden}\\b|export\\s*\\{[^}]*\\b${forbidden}\\b`,
				);
				expect(content, `${file} must not export retired symbol ${forbidden}`).not.toMatch(
					exportPattern,
				);
			}
		}
	});

	it('rejects a deliberately reintroduced deep import of a retired G4 API', () => {
		const syntheticConsumer = `
			import { readCompositionPolicy } from '$lib/render/g4/publication';
			import { evaluateUReceiver } from '../render/g4/u-receiver';
			import { admitFieldQuery } from '$lib/render/g4/field-query.ts';
		`;
		expect(findForbiddenRetiredG4Imports(syntheticConsumer)).toEqual([
			'$lib/render/g4/publication',
			'../render/g4/u-receiver',
			'$lib/render/g4/field-query.ts',
		]);
	});
});
