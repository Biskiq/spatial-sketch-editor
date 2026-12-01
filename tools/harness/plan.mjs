import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const EDITOR = 'apps/editor/';
// Heavy and API suites follow their own paths on a pull request.
const HEAVY_PATHS = /^(?:packages\/|apps\/editor\/src\/lib\/(?:layout|render|authoring)\/)/;
const API_PATHS = /^(?:apps\/api\/(?!AGENTS\.md$)|packages\/)/;
const PROTECTED_TEST = /\.(?:test\.(?:ts|mjs|js)|spec\.(?:ts|js))$/;
const CONFIG = /(?:^|\/)(?:\.[^/]+|[^/]*config[^/]*|package(?:-lock)?\.json|Dockerfile[^/]*)$/i;
const CRITICAL =
	/(?:^|[\/.-])(?:auth|security|login|session|persist\w*|serializ\w*|schema|contract|kernel|geometry|topology|native-form|boundary|release|publication|save)(?=[\/.-]|$)/i;
const DOCS = /^(?:(?:docs|broad-research)\/.*\.md|README\.md)$/i;

function git(...args) {
	return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

// Keep unchanged one-line resource references eligible for Minimal. A
// multiline reference or an escape is uncertain and needs editor verification.
function sameStyleDependencies(before, after) {
	const dependencies = (source) => {
		if (source.includes('\\')) return null;
		const lines = source.split('\n').filter((line) => /@import\b|url\s*\(/i.test(line));
		if (
			lines.some((line) =>
				/@import\b/i.test(line) ? !/;/.test(line) : /url\s*\([^)]*$/i.test(line),
			)
		)
			return null;
		return JSON.stringify(lines);
	};
	const previous = dependencies(before);
	return previous !== null && previous === dependencies(after);
}

// One plain, terminal style block and identical bytes outside it.
export function styleOnly(before, after) {
	const block = /^(?<prefix>[\s\S]*\n)<style>(?<css>[^<]*)<\/style>(?<suffix>\s*)$/;
	const a = block.exec(before)?.groups;
	const b = block.exec(after)?.groups;
	return Boolean(
		a &&
			b &&
			a.prefix === b.prefix &&
			a.suffix === b.suffix &&
			!/<\/?style\b/i.test(a.prefix) &&
			sameStyleDependencies(a.css, b.css),
	);
}

function fileProfile({ path, status, oldMode, newMode }, read) {
	if ([oldMode, newMode].some((mode) => !['000000', '100644'].includes(mode))) return 'full';
	if (
		PROTECTED_TEST.test(path) ||
		CONFIG.test(path) ||
		/^(?:docs\/README\.md|AGENTS\.md|apps\/api\/AGENTS\.md)$/i.test(path)
	)
		return 'full';
	if (DOCS.test(path)) return 'minimal';
	if (!/^apps\/editor\/(?:src|static)\//.test(path)) return 'full';
	if (
		path.endsWith('.css') &&
		status !== 'D' &&
		(path.startsWith(EDITOR + 'static/') ||
			sameStyleDependencies(status === 'A' ? '' : read('base', path), read('head', path)))
	) {
		return 'minimal';
	}
	if (
		path.endsWith('.svelte') &&
		status === 'M' &&
		styleOnly(read('base', path), read('head', path))
	) {
		return 'minimal';
	}
	if (
		/^apps\/editor\/src\/(?:lib\/(?:layout|platform|visitor|types|render\/layout|authoring\/(?:f4|layout|adapters|project-session))\/|routes\/p\/|hooks\.)/.test(
			path,
		) ||
		CRITICAL.test(path) ||
		/\.(?:json|wasm|sql|ya?ml|toml)$/.test(path)
	)
		return 'full';
	// Ordinary editor source runs Lean. There is no separate focused profile.
	return 'lean';
}

export function createPlan(eventName, event, head) {
	if (!SHA.test(head ?? '') || git('rev-parse', 'HEAD').trim() !== head) {
		throw new Error('checkout does not match the tested SHA');
	}
	if (eventName === 'workflow_dispatch' || eventName === 'schedule') {
		// Postsubmit and the daily audit certify the whole manifest; neither is
		// a delta, so both always carry the Full population.
		return { profile: 'full', head, heavy: true, api: true };
	}
	if (eventName === 'push') {
		if (process.env.GITHUB_REF !== 'refs/heads/main') {
			throw new Error('a push certification is only defined for main');
		}
		const before = event?.before;
		return {
			profile: 'full',
			head,
			base: SHA.test(before ?? '') ? before : null,
			heavy: true,
			api: true,
		};
	}
	const group = eventName === 'merge_group';
	if (!group && eventName !== 'pull_request') throw new Error('unsupported CI event');
	const base = group ? event.merge_group?.base_sha : event.pull_request?.base?.sha;
	if (!SHA.test(base ?? '') || (group && event.merge_group?.head_sha !== head)) {
		throw new Error('invalid event comparison SHAs');
	}
	git('merge-base', '--is-ancestor', base, head);
	// Disable rename detection so the previous path is always classified as well.
	const fields = git('diff', '--raw', '--no-renames', '-z', base, head).split('\0');
	if (fields.pop() !== '' || fields.length % 2 !== 0) throw new Error('unreadable git delta');
	const changes = [];
	for (let i = 0; i < fields.length; i += 2) {
		const match = /^:(\d{6}) (\d{6}) [\da-f]+ [\da-f]+ ([AMDT])$/.exec(fields[i]);
		const path = fields[i + 1];
		if (!match || !path || path.includes('\uFFFD'))
			throw new Error('unreadable changed path or mode');
		const [, oldMode, newMode, status] = match;
		const profile = fileProfile({ path, status, oldMode, newMode }, (side, file) =>
			git('show', `${side === 'base' ? base : head}:${file}`),
		);
		changes.push({ path, profile });
	}
	const profile = group
		? 'full'
		: changes.some((change) => change.profile !== 'minimal')
			? 'lean'
			: 'minimal';
	// Full certification always carries both obligations, whatever the batch
	// delta happens to touch; Lean follows the changed paths.
	const heavy = group || changes.some((change) => HEAVY_PATHS.test(change.path));
	const api = group || changes.some((change) => API_PATHS.test(change.path));
	return { profile, head, base, heavy, api, changes };
}

export function eventPlan() {
	return createPlan(
		process.env.GITHUB_EVENT_NAME,
		JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
		process.env.GITHUB_SHA,
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const plan = eventPlan();
	console.log(JSON.stringify(plan, null, 2));
	appendFileSync(
		process.env.GITHUB_OUTPUT,
		`profile=${plan.profile}\nbase=${plan.base ?? ''}\nheavy=${Number(Boolean(plan.heavy))}\napi=${Number(Boolean(plan.api))}\n`,
	);
}
