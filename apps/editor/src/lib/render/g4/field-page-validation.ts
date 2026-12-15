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
import { MOMENT_REQUIREMENTS, type MomentRequirement } from './response';
import { validateSpectralModel } from './units';

function validateMomentList(value: unknown, path: string, issues: ValidationIssue[]) {
	if (!Array.isArray(value)) {
		issues.push(issue(path, 'missing-moment-list', 'A moment list is required.'));
		return;
	}
	const seen = new Set<string>();
	value.forEach((entry, index) => {
		if (!MOMENT_REQUIREMENTS.includes(entry as MomentRequirement))
			issues.push(
				issue(`${path}[${index}]`, 'unknown-moment-requirement', 'Unknown moment requirement.'),
			);
		if (seen.has(String(entry)))
			issues.push(
				issue(
					`${path}[${index}]`,
					'duplicate-moment-requirement',
					'Moment requirements must be unique.',
				),
			);
		seen.add(String(entry));
	});
}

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
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	basisMoments: readonly MomentRequirement[],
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
		validateMomentList(moments, `${path}.moments`, issues);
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
	const n = Array.isArray(moments) ? moments.length : 0;
	if (!Array.isArray(b.sum) || b.sum.length !== n || !b.sum.every(isFiniteNumber))
		issues.push(
			issue(`${path}.sum`, 'invalid-block-sum', 'Block sum must have one finite value per moment.'),
		);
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
					`Cross-products must have ${expected} finite upper-triangle entries.`,
				),
			);
	}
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
	if (!isPositiveFinite(l.edgeLengthM2))
		issues.push(
			issue(
				`${path}.edgeLengthM2`,
				'invalid-boundary-length',
				'Boundary edge length must be positive and finite.',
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
): MomentRequirement[] {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-basis', 'A basis generation is required.'));
		return [];
	}
	const basis = value as Record<string, unknown>;
	if (!isNonEmptyString(basis.generation))
		issues.push(
			issue(`${path}.generation`, 'invalid-basis-generation', 'Basis generation is required.'),
		);
	for (const problem of validateSpectralModel(basis.spectral, `${path}.spectral`))
		issues.push(problem);
	validateMomentList(basis.moments, `${path}.moments`, issues);
	return Array.isArray(basis.moments) ? (basis.moments as MomentRequirement[]) : [];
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
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	basisMoments: readonly MomentRequirement[],
	issues: ValidationIssue[],
) {
	if (!Array.isArray(value)) {
		issues.push(issue(path, 'missing-blocks', 'Blocks must be a list.'));
		return;
	}
	const blockKeys = new Set<string>();
	value.forEach((block, index) => {
		const base = `${path}[${index}]`;
		validateBlock(block, base, cellIds, sources, replicates, basisMoments, issues);
		const b = block as Record<string, unknown>;
		const key = `${String(b.sourceId)}|${String(b.replicateId)}|${String(b.leafId)}`;
		if (blockKeys.has(key))
			issues.push(issue(base, 'duplicate-block', 'A source/replicate/leaf block must be unique.'));
		blockKeys.add(key);
	});
}
