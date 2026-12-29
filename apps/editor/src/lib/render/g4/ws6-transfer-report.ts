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
 * therefore left out of the transported copy instead of failing delivery.
 */
import type { CausticReport } from './caustic-producer';

/** Per-objective rows a worker reply will carry; larger tables stay in-process. */
export const WS6_TRANSFER_ROW_LIMIT = 512;

export function transferableCausticReport(report: CausticReport): CausticReport {
	const inventory = report.baselineInventory;
	const reconciliation = report.reconciliation;
	const strata = report.strata;
	const dropInventory = inventory != null && inventory.rows.length > WS6_TRANSFER_ROW_LIMIT;
	const dropReconciliation =
		reconciliation != null && reconciliation.objectives.length > WS6_TRANSFER_ROW_LIMIT;
	const dropStrata = strata != null && strata.strata.length > WS6_TRANSFER_ROW_LIMIT;
	if (!dropInventory && !dropReconciliation && !dropStrata) return report;
	const {
		baselineInventory: _baselineInventory,
		reconciliation: _reconciliation,
		strata: _strata,
		...rest
	} = report;
	return {
		...rest,
		...(dropInventory ? {} : { baselineInventory: inventory }),
		...(dropReconciliation ? {} : { reconciliation }),
		...(dropStrata ? {} : { strata }),
	};
}
