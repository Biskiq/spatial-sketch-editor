/**
 * Gate for agent-facing instruction text.
 *
 *   node tools/agents/check-agent-text.mjs              # check
 *   node tools/agents/check-agent-text.mjs --write-budget  # record a prune
 *
 * The budget is the mechanism that keeps a prune from being undone: a lowered
 * ceiling is a required part of the same change.
 */
import {
	agentTextFiles,
	checkAgentText,
	formatFailures,
	measure,
	readBudget,
	writeBudget,
} from './agent-text.mjs';

function main() {
	const argv = process.argv.slice(2);
	if (argv.includes('--write-budget')) {
		const previous = (() => {
			try {
				return readBudget();
			} catch {
				return undefined;
			}
		})();
		writeBudget(measure(agentTextFiles(undefined, previous)), previous);
		console.log('agent text budget: wrote tools/agents/text-budget.json');
		return;
	}

	const { measurement, failures } = checkAgentText();
	if (argv.includes('--report')) {
		const bytes = measurement.reduce((sum, file) => sum + file.bytes, 0);
		console.log(`instruction files: ${measurement.length}, ${bytes} bytes`);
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
	console.log('agent text: ok');
}

main();
