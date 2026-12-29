/**
 * G4 · CP3C.2 worker transport projection for the production report.
 *
 * The authoritative report built by `openCausticContinuation` carries the full
 * per-objective baseline inventory, D5 reconciliation rows and unseen strata.
 * A demanding World can freeze thousands of objectives, and those tables exceed
 * the structured-clone payload that a bounded worker reply can carry. The page
 * consumes labels, coverage, terminal groups and progress flags from the reply;
 * the full tables remain in the in-process report and in the terminal observer
 * callbacks used by the evidence harnesses. Oversized optional tables are
 * therefore left out of the transported copy instead of failing delivery, and
 * the copy records exactly which tables were elided.
 */
import type { CausticReport } from './caustic-producer';

/** Per-objective rows a worker reply will carry; larger tables stay in-process. */
export const WS6_TRANSFER_ROW_LIMIT = 512;

type ElidedTable = 'baselineInventory' | 'reconciliation' | 'strata';

export function transferableCausticReport(report: CausticReport): CausticReport {
	const inventory = report.baselineInventory;
	const reconciliation = report.reconciliation;
	const strata = report.strata;
	const elided: ElidedTable[] = [];
	if (inventory != null && inventory.rows.length > WS6_TRANSFER_ROW_LIMIT)
		elided.push('baselineInventory');
	if (reconciliation != null && reconciliation.objectives.length > WS6_TRANSFER_ROW_LIMIT)
		elided.push('reconciliation');
	if (strata != null && strata.strata.length > WS6_TRANSFER_ROW_LIMIT) elided.push('strata');
	if (elided.length === 0) return report;
	const {
		baselineInventory: _baselineInventory,
		reconciliation: _reconciliation,
		strata: _strata,
		...rest
	} = report;
	return {
		...rest,
		...(elided.includes('baselineInventory') ? {} : { baselineInventory: inventory }),
		...(elided.includes('reconciliation') ? {} : { reconciliation }),
		...(elided.includes('strata') ? {} : { strata }),
		transportElision: { elided, rowLimit: WS6_TRANSFER_ROW_LIMIT },
	};
}
