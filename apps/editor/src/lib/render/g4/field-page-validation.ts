/**
 * G4 · field page structural validation helpers.
 *
 * Cell, partition, basis, block and name-list checks shared by the field page
 * validator. Kept separate from the page contract so field.ts stays within the
 * locality budget.
 */
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPositiveFinite,
	isPositiveInteger,
	type ValidationIssue,
} from './contract';
import {
	blockChannels,
	validateBasisLayout,
	validateMomentRequirements,
	type BasisLayout,
} from './moment-validation';
import type { MomentRequirement } from './response';
import { validateSpectralModel } from './units';

export type PartitionCellInfo = {
	readonly coverage: string;
	readonly coveredAreaM2: number | undefined;
};

export type RootCountInfo = {
	readonly roots: number | undefined;
	readonly misses: number | undefined;
};

function validateCell(cell: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof cell !== 'object' || cell === null) {
		issues.push(issue(path, 'invalid-field-cell', 'A field cell must be an object.'));
		return;
	}
	const c = cell as Record<string, unknown>;
	if (!isNonEmptyString(c.leafId))
		issues.push(issue(`${path}.leafId`, 'invalid-leaf-id', 'Field cell leaf id is required.'));
	if (!isPositiveFinite(c.geometricAreaM2))
		issues.push(
			issue(
				`${path}.geometricAreaM2`,
				'invalid-cell-area',
				'Cell geometric area must be positive and finite.',
			),
		);
	if (!isNonNegativeFinite(c.coveredAreaM2))
		issues.push(
			issue(
				`${path}.coveredAreaM2`,
				'invalid-cell-area',
				'Cell covered area must be finite and nonnegative.',
			),
		);
	else if (isPositiveFinite(c.geometricAreaM2) && c.coveredAreaM2 > c.geometricAreaM2 + 1e-9)
		issues.push(
			issue(
				`${path}.coveredAreaM2`,
				'cell-area-exceeds-geometric',
				'Cell covered area cannot exceed geometric area.',
			),
		);
	if (!isNonNegativeFinite(c.supportErrorM2))
		issues.push(
			issue(
				`${path}.supportErrorM2`,
				'invalid-support-error',
				'Cell support error must be finite and nonnegative.',
			),
		);
	else if (isNonNegativeFinite(c.coveredAreaM2) && c.supportErrorM2 > c.coveredAreaM2 + 1e-9)
		issues.push(
			issue(
				`${path}.supportErrorM2`,
				'support-error-exceeds-covered',
				'Cell support error cannot exceed covered area.',
			),
		);
	if (
		!['supported', 'sampled-zero', 'missing-coverage', 'uncertain', 'withheld'].includes(
			String(c.coverage),
		)
	)
		issues.push(
			issue(`${path}.coverage`, 'unknown-coverage-state', 'Unknown cell coverage state.'),
		);
	if (
		c.coverage === 'missing-coverage' &&
		isNonNegativeFinite(c.coveredAreaM2) &&
		c.coveredAreaM2 !== 0
	)
		issues.push(
			issue(
				`${path}.coveredAreaM2`,
				'missing-coverage-with-area',
				'Missing coverage is not a positive measured domain.',
			),
		);
	if (
		(c.coverage === 'supported' || c.coverage === 'sampled-zero') &&
		isNonNegativeFinite(c.coveredAreaM2) &&
		!(c.coveredAreaM2 > 0)
	)
		issues.push(
			issue(
				`${path}.coveredAreaM2`,
				'covered-cell-zero-area',
				'Supported and sampled-zero cells must have positive covered area.',
			),
		);
}

function validateBlock(
	block: unknown,
	path: string,
	cellIds: ReadonlySet<string>,
	cells: ReadonlyMap<string, PartitionCellInfo>,
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	basisMoments: readonly MomentRequirement[],
	basisLayout: BasisLayout | null,
	rootCounts: ReadonlyMap<string, RootCountInfo>,
	issues: ValidationIssue[],
) {
	if (typeof block !== 'object' || block === null) {
		issues.push(issue(path, 'invalid-field-block', 'A field block must be an object.'));
		return;
	}
	const b = block as Record<string, unknown>;
	if (!isNonEmptyString(b.sourceId) || !sources.has(b.sourceId))
		issues.push(
			issue(
				`${path}.sourceId`,
				'unknown-block-source',
				'Block source is not declared on the page.',
			),
		);
	if (!isNonEmptyString(b.replicateId) || !replicates.has(b.replicateId))
		issues.push(
			issue(
				`${path}.replicateId`,
				'unknown-block-replicate',
				'Block replicate is not declared on the page.',
			),
		);
	if (!isNonEmptyString(b.leafId) || !cellIds.has(b.leafId))
		issues.push(
			issue(`${path}.leafId`, 'unknown-block-leaf', 'Block leaf is not declared on the page.'),
		);
	else {
		const cell = cells.get(b.leafId);
		if (cell && cell.coverage !== 'supported')
			issues.push(
				issue(
					`${path}.leafId`,
					cell.coverage === 'sampled-zero'
						? 'block-on-sampled-zero'
						: 'block-on-unsupported-coverage',
					'An occupied block needs a supported leaf; sampled-zero, missing, uncertain and withheld cells cannot carry stored scores.',
				),
			);
		else if (cell && !(cell.coveredAreaM2 !== undefined && cell.coveredAreaM2 > 0))
			issues.push(
				issue(
					`${path}.leafId`,
					'block-on-missing-coverage',
					'An occupied block needs a leaf with positive covered support, not a zero-area cell.',
				),
			);
	}
	if (isNonEmptyString(b.sourceId) && isNonEmptyString(b.replicateId)) {
		const countKey = JSON.stringify([b.sourceId, b.replicateId]);
		const rootCount = rootCounts.get(countKey);
		if (!rootCount || !isPositiveInteger(rootCount.roots))
			issues.push(
				issue(
					`${path}`,
					'block-without-sampled-support',
					'An occupied block requires positive root sampling support for its source and replicate.',
				),
			);
		else if (
			isNonNegativeFinite(rootCount.misses) &&
			typeof rootCount.misses === 'number' &&
			rootCount.misses >= rootCount.roots!
		)
			issues.push(
				issue(
					`${path}`,
					'block-without-hit-support',
					'An occupied block needs at least one sampled non-miss root; all-miss work has no block.',
				),
			);
	}
	if (!isPositiveInteger(b.scoreCount))
		issues.push(
			issue(
				`${path}.scoreCount`,
				'zero-score-block',
				'A stored block needs at least one occupied score; zero scores consume no block.',
			),
		);
	const moments = b.moments;
	if (!Array.isArray(moments) || moments.length === 0)
		issues.push(
			issue(`${path}.moments`, 'missing-block-moments', 'A block needs at least one moment.'),
		);
	else {
		validateMomentRequirements(moments, `${path}.moments`, issues);
		moments.forEach((moment, index) => {
			if (!basisMoments.includes(moment as MomentRequirement))
				issues.push(
					issue(
						`${path}.moments[${index}]`,
						'moment-not-in-basis',
						'Block moment is not in the page basis.',
					),
				);
		});
	}
	const channels = blockChannels(
		basisLayout,
		Array.isArray(moments) ? (moments as MomentRequirement[]) : [],
	);
	const n = channels.length;
	if (n === 0 && Array.isArray(moments) && moments.length > 0)
		issues.push(
			issue(
				`${path}.moments`,
				'block-moment-without-channel',
				'Block moments do not resolve to scalar basis channels.',
			),
		);
	if (!Array.isArray(b.sum) || b.sum.length !== n || !b.sum.every(isFiniteNumber))
		issues.push(
			issue(
				`${path}.sum`,
				'invalid-block-sum',
				`Block sum must have ${n} finite scalar channel values derived from the basis layout.`,
			),
		);
	else {
		channels.forEach((channel, index) => {
			if (!channel.signed && (b.sum as number[])[index]! < 0)
				issues.push(
					issue(
						`${path}.sum[${index}]`,
						'negative-nondual-channel',
						`Channel ${channel.id} (${channel.kind}) is nonnegative.`,
					),
				);
		});
	}
	if (b.crossProducts !== undefined) {
		const expected = (n * (n + 1)) / 2;
		if (
			!Array.isArray(b.crossProducts) ||
			b.crossProducts.length !== expected ||
			!b.crossProducts.every(isFiniteNumber)
		)
			issues.push(
				issue(
					`${path}.crossProducts`,
					'invalid-cross-products',
					`Cross-products must have ${expected} finite upper-triangle entries for ${n} scalar channels.`,
				),
			);
		else {
			for (let i = 0; i < n; i += 1) {
				const diagonal = (i * (i + 1)) / 2 + i;
				if (!channels[i]!.signed && (b.crossProducts as number[])[diagonal]! < 0)
					issues.push(
						issue(
							`${path}.crossProducts[${diagonal}]`,
							'negative-nondual-variance',
							`Diagonal second moment of channel ${channels[i]!.id} is nonnegative.`,
						),
					);
			}
		}
	}
}

export function validatePartitionCells(value: unknown): Map<string, PartitionCellInfo> {
	const cells = new Map<string, PartitionCellInfo>();
	if (typeof value !== 'object' || value === null) return cells;
	const partition = value as Record<string, unknown>;
	if (!Array.isArray(partition.cells)) return cells;
	for (const raw of partition.cells) {
		if (typeof raw !== 'object' || raw === null) continue;
		const c = raw as Record<string, unknown>;
		if (typeof c.leafId !== 'string' || c.leafId.length === 0) continue;
		cells.set(c.leafId, {
			coverage: typeof c.coverage === 'string' ? c.coverage : 'unknown',
			coveredAreaM2: isNonNegativeFinite(c.coveredAreaM2) ? c.coveredAreaM2 : undefined,
		});
	}
	return cells;
}

export function validateBoundaryLink(
	link: unknown,
	path: string,
	cellIds: ReadonlySet<string>,
	issues: ValidationIssue[],
) {
	if (typeof link !== 'object' || link === null) {
		issues.push(issue(path, 'invalid-boundary-link', 'A boundary link must be an object.'));
		return;
	}
	const l = link as Record<string, unknown>;
	if (!isNonEmptyString(l.from) || !cellIds.has(l.from))
		issues.push(
			issue(`${path}.from`, 'unknown-boundary-cell', 'Boundary link source leaf is unknown.'),
		);
	if (!isNonEmptyString(l.to) || !cellIds.has(l.to))
		issues.push(
			issue(`${path}.to`, 'unknown-boundary-cell', 'Boundary link destination leaf is unknown.'),
		);
	if (l.from === l.to)
		issues.push(issue(`${path}.to`, 'self-boundary-link', 'Boundary link must connect two cells.'));
	if (!isPositiveFinite(l.edgeLengthM))
		issues.push(
			issue(
				`${path}.edgeLengthM`,
				'invalid-boundary-length',
				'Boundary edge length in metres must be positive and finite.',
			),
		);
	if (typeof l.barrier !== 'boolean')
		issues.push(
			issue(`${path}.barrier`, 'invalid-barrier-flag', 'Boundary barrier flag must be boolean.'),
		);
}

export function validatePartition(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): Set<string> {
	const cellIds = new Set<string>();
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-partition', 'A partition generation and cells are required.'));
		return cellIds;
	}
	const partition = value as Record<string, unknown>;
	if (!isNonEmptyString(partition.generation))
		issues.push(
			issue(
				`${path}.generation`,
				'invalid-partition-generation',
				'Partition generation is required.',
			),
		);
	if (!Array.isArray(partition.cells) || partition.cells.length === 0)
		issues.push(issue(`${path}.cells`, 'missing-cells', 'A field page needs at least one cell.'));
	else
		partition.cells.forEach((cell, index) => {
			validateCell(cell, `${path}.cells[${index}]`, issues);
			const id = (cell as Record<string, unknown> | undefined)?.leafId;
			if (typeof id === 'string') {
				if (cellIds.has(id))
					issues.push(
						issue(
							`${path}.cells[${index}].leafId`,
							'duplicate-leaf-id',
							'Leaf ids must be unique.',
						),
					);
				cellIds.add(id);
			}
		});
	return cellIds;
}

export function validateBasis(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): { moments: MomentRequirement[]; layout: BasisLayout | null } {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-basis', 'A basis generation is required.'));
		return { moments: [], layout: null };
	}
	const basis = value as Record<string, unknown>;
	if (!isNonEmptyString(basis.generation))
		issues.push(
			issue(`${path}.generation`, 'invalid-basis-generation', 'Basis generation is required.'),
		);
	for (const problem of validateSpectralModel(basis.spectral, `${path}.spectral`))
		issues.push(problem);
	validateMomentRequirements(basis.moments, `${path}.moments`, issues);
	const moments = Array.isArray(basis.moments) ? (basis.moments as MomentRequirement[]) : [];
	const layout = validateBasisLayout(basis.layout, moments, `${path}.layout`, issues);
	return { moments, layout };
}

export function validateNameList(
	value: unknown,
	path: string,
	label: string,
	issues: ValidationIssue[],
): Set<string> {
	const names = new Set<string>();
	if (!Array.isArray(value) || value.length === 0 || !value.every(isNonEmptyString))
		issues.push(issue(path, `invalid-${label}s`, `At least one ${label} id is required.`));
	else
		value.forEach((name, index) => {
			if (names.has(name))
				issues.push(
					issue(`${path}[${index}]`, `duplicate-${label}-id`, `${label} ids must be unique.`),
				);
			names.add(name);
		});
	return names;
}

export function validateBlocks(
	value: unknown,
	path: string,
	cellIds: ReadonlySet<string>,
	cells: ReadonlyMap<string, PartitionCellInfo>,
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	basisMoments: readonly MomentRequirement[],
	basisLayout: BasisLayout | null,
	rootCounts: ReadonlyMap<string, RootCountInfo>,
	issues: ValidationIssue[],
) {
	if (!Array.isArray(value)) {
		issues.push(issue(path, 'missing-blocks', 'Blocks must be a list.'));
		return;
	}
	const blockKeys = new Set<string>();
	value.forEach((block, index) => {
		const base = `${path}[${index}]`;
		validateBlock(
			block,
			base,
			cellIds,
			cells,
			sources,
			replicates,
			basisMoments,
			basisLayout,
			rootCounts,
			issues,
		);
		if (typeof block !== 'object' || block === null) return;
		const b = block as Record<string, unknown>;
		const key = JSON.stringify([b.sourceId, b.replicateId, b.leafId]);
		if (blockKeys.has(key))
			issues.push(issue(base, 'duplicate-block', 'A source/replicate/leaf block must be unique.'));
		blockKeys.add(key);
	});
}
