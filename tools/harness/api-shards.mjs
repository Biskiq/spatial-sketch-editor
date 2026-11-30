/**
 * The DB lane's three shards, and its exact inventory.
 *
 * Each shard is a runner file with static imports, so its membership is
 * reviewable and cannot be resolved differently by the test transformer. The
 * union of the three must equal every `*.test.mjs` the complete runner imports,
 * so a new contract file cannot be silently absent from all shards.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const API_SHARDS = {
	auth: 'run-auth.mjs',
	lifecycle: 'run-lifecycle.mjs',
	core: 'run-core.mjs',
};

function importsOf(path) {
	const text = readFileSync(path, 'utf8');
	return [...text.matchAll(/^import '\.\/(.+\.test\.mjs)';$/gm)].map((match) => match[1]);
}

export function shardFiles(shard, directory = 'apps/api/tests') {
	const runner = API_SHARDS[shard];
	if (!runner) throw new Error(`unknown API shard ${JSON.stringify(shard)}`);
	return importsOf(join(directory, runner));
}

export function inventory(directory = 'apps/api/tests') {
	const files = readdirSync(directory)
		.filter((name) => name.endsWith('.test.mjs'))
		.sort();
	const imported = importsOf(join(directory, 'run.mjs')).sort();
	const assigned = Object.values(API_SHARDS)
		.flatMap((runner) => importsOf(join(directory, runner)))
		.sort();
	return { files, imported, assigned };
}

export function inventoryIssues(directory) {
	const { files, imported, assigned } = inventory(directory);
	const issues = [];
	const unique = new Set(assigned);
	if (unique.size !== assigned.length) issues.push('a test file appears in more than one shard');
	for (const file of files) {
		if (!imported.includes(file)) issues.push(`${file} exists but run.mjs does not import it`);
		if (!unique.has(file)) issues.push(`${file} is in no shard`);
	}
	for (const file of imported) {
		if (!files.includes(file)) issues.push(`run.mjs imports missing ${file}`);
		if (!unique.has(file)) issues.push(`${file} is imported but in no shard`);
	}
	for (const file of unique) {
		if (!files.includes(file)) issues.push(`shard names unknown ${file}`);
	}
	return issues;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const issues = inventoryIssues();
	if (issues.length > 0) {
		console.error(`api-shards: ${issues.join('; ')}`);
		process.exit(1);
	}
	const { files } = inventory();
	console.log(`api-shards: ${files.length} files across ${Object.keys(API_SHARDS).length} shards`);
}
