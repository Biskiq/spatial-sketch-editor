import { serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import type { CausticReport } from '$lib/render/g4/caustic-producer';
import {
	applyWs6ConsumerPublication,
	buildWs6CoverageReport,
	buildWs6ProductionStrata,
} from '$lib/render/g4/ws6-coverage-accounting';
import { summarizeWs6Accuracy } from '$lib/render/g4/ws6-accuracy-summary';
import { buildWs6BaselineInventory } from '$lib/render/g4/ws6-baseline-inventory';
import { reconcileWs6TerminalChecks } from '$lib/render/g4/ws6-terminal-reconciliation';
import {
	evaluateWs6TerminalChecks,
	type Ws6TerminalEvidence,
	type Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';
import {
	encodedBytesWithin,
	transferableCausticReport,
	WS6_REPORT_BYTES,
	WS6_REPORT_REFUSED,
} from '$lib/render/g4/ws6-transfer-report';

/** A sealed report of a World with this many objectives, sources and casters, with every table. */
function reportOf(objectives: number, sources: number, casters: number): CausticReport {
	const sourceIds = Array.from({ length: sources }, (_, s) => `World/Rooms/lamp-${s}/emitter`);
	const casterIds = Array.from({ length: casters }, (_, c) => `World/Rooms/room-${c}/pane-${c}`);
	const targets: Ws6TerminalTargets = {
		contract: 'g4-ws6-terminal-targets/v1',
		sourceIds,
		leafCount: objectives,
		objectives: Array.from({ length: objectives }, (_, i) => ({
			objectiveId: `World/Rooms/room-${i}/floor#flux:base-tile:${i}`,
			kind: 'flux' as const,
			regionKind: 'base-tile' as const,
			channel: i % 3,
			leaves: [i],
			areasM2: null,
			fraction: 0.1,
			scaleBySource: sourceIds.map(() => 1),
			floorFraction: 0,
			floorBySource: sourceIds.map(() => 0),
		})),
		requiredCasters: sourceIds.map(() => casterIds),
	};
	const evidence: Ws6TerminalEvidence = {
		varianceBySource: sourceIds.map(() => Array.from({ length: objectives }, (_, i) => i % 2)),
		casters: sourceIds.flatMap((sourceId) =>
			casterIds.map((casterId) => ({
				sourceId,
				casterId,
				sparse: true,
				reasons: ['unobserved-caster'],
			})),
		),
	};
	const terminal = evaluateWs6TerminalChecks(targets, evidence);
	const strata = buildWs6ProductionStrata({ targets, evidence });
	return {
		labels: ['limited'],
		casters: casterIds,
		casterAdmission: casterIds.map((caster, i) => ({
			caster,
			kind: i % 2 ? 'dielectric' : 'specular',
			occurrencePath: caster,
			revision: 'r0',
			materials: [],
			admitted: true,
			reason: null,
		})),
		coarserAreas: [],
		rootRanges: [],
		sources: sourceIds,
		terminal,
		accuracy: summarizeWs6Accuracy(targets, evidence, terminal, strata, 'complete'),
		baselineInventory: buildWs6BaselineInventory({
			targets,
			evidence,
			randomizationIdsBySource: Object.fromEntries(
				sourceIds.map((id) => [id, Array.from({ length: 8 }, (_, r) => `epoch:${id}:r${r}`)]),
			),
		}),
		reconciliation: reconcileWs6TerminalChecks({ targets, evidence }),
		strata,
		coverage: buildWs6CoverageReport({
			outcome: 'published',
			published: true,
			readbackQualified: true,
			d1Labels: [],
			labels: [],
			untransported: [],
			casterAdmission: casterIds.map((caster) => ({
				caster,
				kind: 'dielectric',
				admitted: false,
				reason: 'ordinary-partition-unqualified',
			})),
			transmissionFallback: null,
			fogCount: 0,
			weatherBodies: 0,
			gathered: [],
			planar: [],
			allocationSources: [],
			dispersiveReplay: { required: false, admitted: false, reason: null },
		}),
		lifecycle: { relight: {} },
	} as unknown as CausticReport;
}

const sizeOf = (value: unknown) => serialize(value).byteLength;

describe('CP3C.2 worker transport of the report', () => {
	it('bounds what structured clone writes from above, and closely', () => {
		const shared = ['twice'];
		for (const value of [
			reportOf(8, 2, 2),
			{ text: 'ascii', wide: '漢字', shared, again: shared, none: undefined, no: null },
			{ bytes: new Uint8Array(1000), floats: new Float64Array(10), list: [1, 2.5, -3, 1e300] },
			new Map<string, unknown>([['a', new Set([1, 2])]]),
		]) {
			const estimate = encodedBytesWithin(value, Number.MAX_SAFE_INTEGER)!;
			expect(estimate).toBeGreaterThanOrEqual(sizeOf(value));
			expect(estimate).toBeLessThan(4 * sizeOf(value) + 64);
		}
		expect(encodedBytesWithin(new Uint8Array(1000), 999)).toBeNull();
	});

	it('sends a small report as it is', () => {
		const report = reportOf(8, 2, 2);
		const sent = transferableCausticReport(report);
		expect(sent.ok && sent.report).toBe(report);
		expect(sent.report.transportElision).toBeUndefined();
	});

	it.each([
		// Rows alone would pass a limit of 512, with megabytes in each table.
		[512, 16, 4],
		[4096, 4, 64],
		[64, 16, 2048],
	])('keeps %i objectives, %i sources and %i casters within the limit', (objectives, sources, casters) => {
		const report = reportOf(objectives, sources, casters);
		expect(sizeOf(report)).toBeGreaterThan(WS6_REPORT_BYTES);
		const sent = transferableCausticReport(report);
		expect(sent.ok).toBe(true);
		if (!sent.ok) return;
		expect(sizeOf(sent.report)).toBeLessThanOrEqual(WS6_REPORT_BYTES);
		const { elided, limitBytes } = sent.report.transportElision!;
		expect(limitBytes).toBe(WS6_REPORT_BYTES);
		expect(elided[0]).toEqual({ path: 'baselineInventory', entries: objectives });
		expect(sent.report.baselineInventory).toBeNull();
		// The counts that a page reads are those of the whole report.
		expect(sent.report.accuracy).toEqual(report.accuracy);
		expect(sent.report.labels).toEqual(report.labels);
		expect(sent.report.terminal!.groups).toEqual(report.terminal!.groups);
		expect(sent.report.casterAdmission.some(({ kind }) => kind === 'dielectric')).toBe(true);
	});

	it('lets a consumer tell gaps that were left behind from a World without gaps', () => {
		const report = reportOf(64, 16, 2048);
		const { coverage } = transferableCausticReport(report).report;
		expect(coverage!.gaps).toEqual([]);
		expect(coverage!.elidedGaps).toEqual({ refused: 2048 });
		const refused = applyWs6ConsumerPublication(coverage!, {
			generationId: 'gen',
			outcome: 'refused',
			reason: 'fog',
			labels: [],
		});
		expect(refused).toMatchObject({ drawn: false, elidedGaps: { refused: 2048 } });
		expect(refused.gaps).toHaveLength(1);
	});

	it('sends the digest of a key that spells out the whole scene, as the gallery has', () => {
		// 548,261 characters in the mounted gallery, twice the limit by itself.
		const key = (last: string) => 'box '.repeat(137_065) + last;
		const small = reportOf(8, 2, 2);
		const sent = transferableCausticReport({ ...small, guideKey: key('a') });
		expect(sent.ok).toBe(true);
		expect(sent.report.transportElision?.elided).toEqual([{ path: 'guideKey', entries: 548_261 }]);
		expect(sent.report.guideKey).toMatch(/^digest:548261:[0-9a-f]{32}$/);
		expect(transferableCausticReport({ ...small, guideKey: key('b') }).report.guideKey).not.toBe(sent.report.guideKey);
		// Nothing else was in the way, so nothing else is gone.
		expect({ ...sent.report, guideKey: null, transportElision: undefined }).toEqual({ ...small, guideKey: null });
	});

	it('refuses a report whose names alone exceed the limit, with one that fits', () => {
		const report = { ...reportOf(8, 2, 2), labels: Array.from({ length: 1e5 }, (_, i) => `label-${i}`) };
		const sent = transferableCausticReport(report);
		expect(sent).toMatchObject({ ok: false, reason: WS6_REPORT_REFUSED });
		expect(sent.report.labels).toEqual([WS6_REPORT_REFUSED]);
		expect(sizeOf(sent.report)).toBeLessThan(WS6_REPORT_BYTES);
	});

	it('fits when every key of the World and every field that grows is huge, refused or not', () => {
		const huge = (name: string) => `${name}:${'漢'.repeat(200_000)}`;
		const small = reportOf(8, 2, 2);
		const keys = {
			lifecycle: { receiverGeometryKey: huge('geometry'), relight: { transportFingerprint: huge('transport') } },
			dispersiveReplay: { required: true, identityKey: huge('replay'), casterKey: huge('casters') },
			spectral: { basisKey: huge('basis') },
		};
		const compact = transferableCausticReport({ ...small, ...keys } as unknown as CausticReport);
		expect(compact.ok).toBe(true);
		expect(sizeOf(compact.report)).toBeLessThanOrEqual(WS6_REPORT_BYTES);
		expect(compact.report.dispersiveReplay.required).toBe(true);
		expect(compact.report.lifecycle.receiverGeometryKey).toMatch(/^digest:/);
		expect(compact.report.accuracy).toEqual(small.accuracy);
		expect(compact.report.transportElision!.elided).toEqual([{ path: 'identities', entries: expect.any(Number) }]);

		// The same long name, again and again: structured clone writes a string every time.
		const names = Array.from({ length: 64 }, () => huge('name'));
		const report = {
			...small,
			...keys,
			sources: names,
			untransported: names,
			receiverFamilies: names.map((family) => ({ family })),
			gathered: names.map((sourceId) => ({ sourceId })),
			memory: { names },
			variability: { names },
			reconstruction: { names },
			timingsMs: Object.fromEntries(names.map((name, i) => [name + i, i])),
			detail: huge('detail'),
			guideKey: huge('guide'),
			labels: ['failed-physical-law', 'preview-approx-transmission', ...names],
			transmissionFallback: 'preview-approx-transmission',
			accuracy: { ...small.accuracy!, strata: { ...small.accuracy!.strata, limitedNames: names } },
		} as unknown as CausticReport;
		const refused = transferableCausticReport(report);
		expect(refused.ok).toBe(false);
		expect(sizeOf(refused.report)).toBeLessThan(WS6_REPORT_BYTES / 16);
		// What a page decides by is what it was.
		expect(refused.report.labels).toEqual(['failed-physical-law', 'preview-approx-transmission', WS6_REPORT_REFUSED]);
		expect(refused.report.transmissionFallback).toBe('preview-approx-transmission');
		expect(refused.report.accuracy).toMatchObject({ limited: small.accuracy!.limited, missed: small.accuracy!.missed });
	});

	it('does not walk a table that is longer than the limit', () => {
		let reads = 0;
		const rows = new Proxy([] as unknown[], {
			get(target, key) {
				if (key === 'length') return 1e9;
				reads += 1;
				return Reflect.get(target, key) as unknown;
			},
		});
		expect(encodedBytesWithin({ rows }, WS6_REPORT_BYTES)).toBeNull();
		expect(reads).toBe(0);
	});
});
