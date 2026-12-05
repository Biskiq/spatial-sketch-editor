/**
 * Gate for agent-facing instruction text.
 *
 *   node tools/agents/check-agent-text.mjs                  # check the worktree
 *   node tools/agents/check-agent-text.mjs --base <rev>     # compare ceilings to <rev>
 *   node tools/agents/check-agent-text.mjs --lower-budget   # record a prune
 *   node tools/agents/check-agent-text.mjs --report         # print the measured set
 *
 * `--base` is the pull request's base revision. Without it the ceilings are
 * only checked against themselves, which cannot see a candidate that raised one;
 * CI always passes it. `--lower-budget` can only lower a ceiling, so recording a
 * prune is safe and authorising growth is not.
 */
import {
	readBudget,
	agentTextFiles,
	checkAgentText,
	formatFailures,
	measure,
	writeBudget,
} from './agent-text.mjs';

function argument(argv, name) {
	const index = argv.indexOf(name);
	return index === -1 ? '' : (argv[index + 1] ?? '');
}

function main() {
	const argv = process.argv.slice(2);

	if (argv.includes('--lower-budget')) {
		const previous = (() => {
			try {
				return readBudget();
			} catch {
				return { entries: [] };
			}
		})();
		writeBudget(measure(agentTextFiles(undefined, previous)), previous);
		console.log('agent text budget: lowered where the text shrank; nothing was raised');
		return;
	}

	const base = argument(argv, '--base') || process.env.AGENT_TEXT_BASE || '';
	const { measurement, failures, historical } = checkAgentText({ base });

	if (argv.includes('--report')) {
		const bytes = measurement.reduce((sum, file) => sum + file.bytes, 0);
		console.log(`instruction files: ${measurement.length}, ${bytes} bytes`);
		console.log(`ceilings compared to: ${historical ? base : 'the worktree only'}`);
		for (const file of measurement) {
			console.log(
				`  ${String(file.bytes).padStart(7)} ${String(file.words).padStart(5)}w  ${file.path}`,
			);
		}
	}
	if (failures.length > 0) {
		console.error(formatFailures(failures));
		process.exitCode = 1;
		return;
	}
	console.log(`agent text: ok${historical ? ` (ceilings since ${base})` : ''}`);
}

try {
	main();
} catch (error) {
	console.error(`agent text: ${error.message}`);
	process.exitCode = 1;
}
