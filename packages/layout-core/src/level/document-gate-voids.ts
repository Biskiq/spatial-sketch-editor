import { MAX_LAYOUT_DIMENSION_METERS } from '../geometry/limits';
import type { LayoutDocumentIssue } from '../plan/issue';
import type { LayoutLevel, LayoutVoid } from '../wall/types';
import type { GateIndex, GateStructureCounters } from './document-gate-index';

/**
 * Step 4 for changed openings: their Level, every explicit cut target and the
 * flat-target rule. `void_consumes_region` is step 7 and lives in the session's
 * physical pass.
 */
export function checkChangedVoids(input: {
	readonly voids: readonly LayoutVoid[];
	readonly levels: readonly LayoutLevel[];
	readonly gateIndex: Pick<GateIndex, 'regionById'>;
	readonly counters: Pick<GateStructureCounters, 'voidsChecked' | 'referencesChecked'>;
	readonly issues: LayoutDocumentIssue[];
	readonly recheckVoidIds: ReadonlySet<string>;
}): void {
	const { voids, levels, gateIndex, counters, issues, recheckVoidIds } = input;
	const levelIds = new Set(levels.map((level) => level.id));
	for (const [index, voidRecord] of voids.entries()) {
		if (!recheckVoidIds.has(voidRecord.id)) continue;
		counters.voidsChecked += 1;
		if (!levelIds.has(voidRecord.levelId)) {
			issues.push({
				path: `$.voids[${index}].levelId`,
				code: 'missing_reference',
				message: `Unknown levelId '${voidRecord.levelId}'`,
			});
			continue;
		}
		const level = levels.find((candidate) => candidate.id === voidRecord.levelId)!;
		if (
			Math.abs(level.elevation + voidRecord.span.bottom) > MAX_LAYOUT_DIMENSION_METERS ||
			Math.abs(level.elevation + voidRecord.span.top) > MAX_LAYOUT_DIMENSION_METERS
		) {
			issues.push({
				path: `$.voids[${index}].span`,
				code: 'dimension_out_of_range',
				message: 'Void span is limited to ±1000 m',
			});
		}
		for (const [cutIndex, regionId] of voidRecord.cuts.entries()) {
			counters.referencesChecked += 1;
			const target = gateIndex.regionById.get(regionId);
			if (target === undefined) {
				issues.push({
					path: `$.voids[${index}].cuts[${cutIndex}]`,
					code: 'missing_reference',
					message: `Unknown regionId '${regionId}'`,
				});
				continue;
			}
			if (target.form !== undefined && target.form.kind !== 'flat') {
				issues.push({
					path: `$.voids[${index}].cuts[${cutIndex}]`,
					code: 'void_target_sloped',
					message: 'Skylights through sloped roofs come later',
				});
			}
		}
	}
}
