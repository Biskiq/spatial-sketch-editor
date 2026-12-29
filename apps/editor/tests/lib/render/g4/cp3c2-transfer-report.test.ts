import { describe, expect, it } from 'vitest';
import type { CausticReport } from '$lib/render/g4/caustic-producer';
import {
	transferableCausticReport,
	WS6_TRANSFER_ROW_LIMIT,
} from '$lib/render/g4/ws6-transfer-report';

const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ index }));
const objectives = (count: number) => Array.from({ length: count }, (_, index) => ({ index }));
const strata = (count: number) => Array.from({ length: count }, (_, index) => ({ index }));

function reportWith(overrides: Record<string, unknown>): CausticReport {
	return { labels: ['limited'], ...overrides } as unknown as CausticReport;
}

describe('CP3C.2 worker transport report projection', () => {
	it('returns small reports untouched and unmarked', () => {
		const report = reportWith({
			baselineInventory: { rows: rows(WS6_TRANSFER_ROW_LIMIT) },
			reconciliation: { objectives: objectives(WS6_TRANSFER_ROW_LIMIT) },
			strata: { strata: strata(WS6_TRANSFER_ROW_LIMIT) },
		});
		const transported = transferableCausticReport(report);
		expect(transported).toBe(report);
		expect(transported.transportElision).toBeUndefined();
	});

	it('elides only oversized tables and records the elision', () => {
		const report = reportWith({
			baselineInventory: { rows: rows(WS6_TRANSFER_ROW_LIMIT + 1) },
			reconciliation: { objectives: objectives(2) },
			strata: { strata: strata(2) },
		});
		const transported = transferableCausticReport(report);
		expect(transported).not.toBe(report);
		expect(transported.baselineInventory).toBeUndefined();
		expect(transported.reconciliation).toBe(report.reconciliation);
		expect(transported.strata).toBe(report.strata);
		expect(transported.transportElision).toEqual({
			elided: ['baselineInventory'],
			rowLimit: WS6_TRANSFER_ROW_LIMIT,
		});
	});

	it('records every elided table when all optional D5 tables are oversized', () => {
		const report = reportWith({
			baselineInventory: { rows: rows(WS6_TRANSFER_ROW_LIMIT + 1) },
			reconciliation: { objectives: objectives(WS6_TRANSFER_ROW_LIMIT + 1) },
			strata: { strata: strata(WS6_TRANSFER_ROW_LIMIT + 1) },
		});
		const transported = transferableCausticReport(report);
		expect(transported.baselineInventory).toBeUndefined();
		expect(transported.reconciliation).toBeUndefined();
		expect(transported.strata).toBeUndefined();
		expect(transported.transportElision).toEqual({
			elided: ['baselineInventory', 'reconciliation', 'strata'],
			rowLimit: WS6_TRANSFER_ROW_LIMIT,
		});
	});
});
