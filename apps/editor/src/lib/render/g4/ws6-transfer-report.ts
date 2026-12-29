/**
 * G4 · CP3C.2 the report as a worker sends it: never larger than one limit, whatever the World.
 *
 * What a page acts on always crosses: outcome, labels, counts of the accuracy goals, coverage and
 * whether each kind of caster was admitted. What only names things one by one is left behind first,
 * in the order of `DETAILS`, and the copy says of each what it lost. A report that is still too
 * large is refused; it is never cut where a page would not notice.
 */
import type { CausticCasterAdmission, CausticReport } from './caustic-producer';
import { hashWords128 } from './measure-stage';

/** Structured-clone bytes of one report. Copying this much takes well under a millisecond. */
export const WS6_REPORT_BYTES = 256 * 1024;

/**
 * An upper bound of what structured clone writes for plain data, given up on beyond `limit`.
 * Objects that appear twice are written once.
 */
export function encodedBytesWithin(value: unknown, limit: number): number | null {
	const seen = new Set<object>();
	const stack: unknown[] = [value];
	let bytes = 16;
	const text = (own: string) => {
		// Two bytes a character once one of them needs it, a tag, a length and a byte of padding.
		bytes += 7 + own.length * (/^[\u0000-\u00ff]*$/.test(own) ? 1 : 2);
	};
	while (stack.length > 0) {
		const own = stack.pop();
		if (typeof own === 'string') text(own);
		else if (typeof own !== 'object' || own === null) bytes += 9;
		else if (seen.has(own)) bytes += 6;
		else {
			seen.add(own);
			bytes += 16;
			if (ArrayBuffer.isView(own)) bytes += own.byteLength + 24;
			else if (own instanceof ArrayBuffer) bytes += own.byteLength;
			else if (Array.isArray(own) || own instanceof Set) {
				// Longer than the limit already: do not look at what is in it.
				if ((Array.isArray(own) ? own.length : own.size) > limit) return null;
				for (const item of own) stack.push(item);
			} else if (own instanceof Map) {
				if (own.size > limit) return null;
				for (const [key, item] of own) stack.push(key, item);
			} else
				for (const key in own) {
					text(key);
					stack.push((own as Record<string, unknown>)[key]);
				}
		}
		if (bytes > limit) return null;
	}
	return bytes;
}

export const WS6_REPORT_REFUSED = 'report-exceeds-transfer-limit';

export type Ws6ReportElision = {
	readonly limitBytes: number;
	readonly encodedBytes: number;
	/** What stayed behind, with how many entries it has where it was made. */
	readonly elided: readonly { readonly path: string; readonly entries: number }[];
};

type Detail = {
	readonly path: string;
	/** `null` when there is nothing to leave behind. */
	readonly leave: (
		report: CausticReport,
	) => { readonly report: CausticReport; readonly entries: number } | null;
};

/** One of each kind of verdict: consumers ask whether such a caster exists, not which. */
function admissionKinds(entries: readonly CausticCasterAdmission[]) {
	const kinds = new Map<string, CausticCasterAdmission>();
	for (const entry of entries) {
		const key = `${entry.kind}|${entry.admitted}|${entry.reason ?? ''}`;
		if (!kinds.has(key)) kinds.set(key, entry);
	}
	return [...kinds.values()];
}

/** Names longer than this cross as a digest of 128 bits: a page only asks whether two are the same. */
const NAME_CHARACTERS = 512;

/** The key of a launch guide spells out every box it aims at: half a megabyte for one gallery. */
export function compactIdentity(name: string): string {
	return name.length <= NAME_CHARACTERS
		? name
		: `digest:${name.length}:${hashWords128(name)
				.map((word) => (word >>> 0).toString(16).padStart(8, '0'))
				.join('')}`;
}

const DETAILS: readonly Detail[] = [
	{
		path: 'guideKey',
		leave: (report) => {
			const { guideKey } = report;
			if (!guideKey || guideKey.length <= NAME_CHARACTERS) return null;
			return {
				report: { ...report, guideKey: compactIdentity(guideKey) },
				entries: guideKey.length,
			};
		},
	},
	{
		path: 'baselineInventory',
		leave: ({ baselineInventory, ...report }) =>
			baselineInventory
				? { report: { ...report, baselineInventory: null }, entries: baselineInventory.rows.length }
				: null,
	},
	{
		path: 'reconciliation',
		leave: ({ reconciliation, ...report }) =>
			reconciliation
				? { report: { ...report, reconciliation: null }, entries: reconciliation.objectives.length }
				: null,
	},
	{
		path: 'strata',
		leave: ({ strata, ...report }) =>
			strata ? { report: { ...report, strata: null }, entries: strata.strata.length } : null,
	},
	{
		path: 'coverage.gaps',
		leave: (report) => {
			const { coverage } = report;
			if (!coverage?.gaps.length) return null;
			const elidedGaps: Record<string, number> = {};
			for (const { disposition } of coverage.gaps)
				elidedGaps[disposition] = (elidedGaps[disposition] ?? 0) + 1;
			return {
				report: { ...report, coverage: { ...coverage, gaps: [], elidedGaps } },
				entries: coverage.gaps.length,
			};
		},
	},
	{
		path: 'terminal.casters',
		leave: (report) =>
			report.terminal?.casters.length
				? {
						report: { ...report, terminal: { ...report.terminal, casters: [] } },
						entries: report.terminal.casters.length,
					}
				: null,
	},
	{
		path: 'casterAdmission',
		leave: (report) => {
			const casterAdmission = admissionKinds(report.casterAdmission);
			return casterAdmission.length < report.casterAdmission.length
				? { report: { ...report, casterAdmission }, entries: report.casterAdmission.length }
				: null;
		},
	},
	{
		path: 'coarserAreas',
		leave: (report) =>
			report.coarserAreas.length
				? { report: { ...report, coarserAreas: [] }, entries: report.coarserAreas.length }
				: null,
	},
	{
		path: 'rootRanges',
		leave: (report) =>
			report.rootRanges.length
				? { report: { ...report, rootRanges: [] }, entries: report.rootRanges.length }
				: null,
	},
];

export type Ws6ReportTransfer =
	| { readonly ok: true; readonly report: CausticReport }
	| {
			readonly ok: false;
			readonly reason: typeof WS6_REPORT_REFUSED;
			/** For the refusal itself: names nothing of the World, and always fits. */
			readonly report: CausticReport;
	  };

export function transferableCausticReport(
	report: CausticReport,
	limitBytes = WS6_REPORT_BYTES,
): Ws6ReportTransfer {
	// Room for the note of what was left behind.
	const room = limitBytes - 2048;
	if (encodedBytesWithin(report, room) !== null) return { ok: true, report };
	const elided: { path: string; entries: number }[] = [];
	let own = report;
	for (const { path, leave } of DETAILS) {
		const left = leave(own);
		if (!left) continue;
		own = left.report;
		elided.push({ path, entries: left.entries });
		const encodedBytes = encodedBytesWithin(own, room);
		if (encodedBytes !== null)
			return {
				ok: true,
				report: { ...own, transportElision: { limitBytes, encodedBytes, elided } },
			};
	}
	return {
		ok: false,
		reason: WS6_REPORT_REFUSED,
		report: {
			...own,
			labels: [WS6_REPORT_REFUSED],
			detail: `limit=${limitBytes}B`,
			casters: [],
			casterAdmission: [],
			receiverFamilies: [],
			sources: [],
			untransported: [],
			gathered: [],
			planar: [],
			allocation: null,
			terminal: null,
			coverage: null,
			variability: null,
			accuracy: null,
			memory: null,
			timingsMs: {},
			lifecycle: {
				...own.lifecycle,
				relight: { ...own.lifecycle.relight, retainedChannels: [], residualSources: [], gains: {} },
			},
		},
	};
}
