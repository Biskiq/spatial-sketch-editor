/**
 * Case-inventory comparison.
 *
 * Two collections of one lane are equivalent only when they name the same
 * files and the same case multiset. The comparison reports the first
 * differences so a failed proof says what diverged.
 */

function counts(cases) {
	const counted = new Map();
	for (const entry of cases ?? []) {
		const key = `${entry.project}\0${entry.id}`;
		counted.set(key, (counted.get(key) ?? 0) + 1);
	}
	return counted;
}

const label = (key) => key.replace('\0', ' ');

/** Differences between two case inventories; empty when they are equivalent. */
export function inventoryDifferences(left, right, limit = 10) {
	const differences = [];
	const leftFiles = new Set((left.files ?? []).map((file) => `${file.project}\0${file.path}`));
	const rightFiles = new Set((right.files ?? []).map((file) => `${file.project}\0${file.path}`));
	for (const file of leftFiles)
		if (!rightFiles.has(file)) differences.push(`file only in the first: ${label(file)}`);
	for (const file of rightFiles)
		if (!leftFiles.has(file)) differences.push(`file only in the second: ${label(file)}`);
	const leftCases = counts(left.cases);
	const rightCases = counts(right.cases);
	for (const [key, count] of leftCases) {
		if (rightCases.get(key) !== count)
			differences.push(`case ${label(key)}: ${count} vs ${rightCases.get(key) ?? 0}`);
	}
	for (const [key, count] of rightCases) {
		if (!leftCases.has(key)) differences.push(`case ${label(key)}: 0 vs ${count}`);
	}
	return differences.slice(0, limit);
}
