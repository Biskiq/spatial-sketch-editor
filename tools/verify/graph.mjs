/**
 * Typed selection facts extracted from source bytes.
 *
 * The graph is deliberately conservative. A literal static, dynamic or
 * re-export specifier is resolved through the repository's own aliases and
 * workspace exports. A literal `import.meta.glob` and a literal `readFileSync`
 * become edges. Anything the parser cannot bound — a non-literal import, a
 * non-literal glob, a directory enumeration or a child process — is reported as
 * opaque so the planner widens to the owner's sound envelope or to Full.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';

import { matchesGlob, sha256 } from './canonical.mjs';

const EXTENSIONS = ['.ts', '.svelte', '.js', '.mjs', '.tsx', '.json', '.css', '.md'];
const TEXT = /\.(?:ts|tsx|js|mjs|svelte|css|json|md)$/;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

const STATIC_SPECIFIER =
	/(?:^|[\s;}])import\s+(?:type\s+)?(?:[\w*{},\s$]+\s+from\s+)?['"]([^'"]+)['"]/gm;
const EXPORT_SPECIFIER =
	/(?:^|[\s;}])export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/gm;
const DYNAMIC_SPECIFIER = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const DYNAMIC_UNRESOLVED = /import\s*\((?!\s*['"])/g;
const CSS_IMPORT_SPECIFIER = /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/g;
const REQUIRE_SPECIFIER = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const REQUIRE_UNRESOLVED = /require\s*\((?!\s*['"])/g;
const GLOB_SPECIFIER = /import\.meta\.glob\s*\(\s*['"]([^'"]+)['"]/g;
const GLOB_UNRESOLVED = /import\.meta\.glob\s*\((?!\s*['"])/g;
const READ_SPECIFIER = /(?:readFileSync|readFile|readFileSync)\s*\(\s*['"]([^'"]+)['"]/g;
const URL_SPECIFIER = /new\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
const CHILD_PROCESS = /\b(?:execSync|spawnSync|execFileSync|spawn|execFile)\s*\(/;
const DIRECTORY_READ = /\b(?:readdirSync|readdir|opendirSync|opendir)\s*\(/;
const GIT_READ = /\bgit\s+(?:show|cat-file|ls-tree|diff)\b|execFileSync\(\s*['"]git['"]/;
const READ_UNRESOLVED = /\b(?:readFileSync|readFile)\s*\(\s*(?!['"])/;
// Syntax this deliberately small parser cannot type: executable code built from
// strings. Widen rather than guess.
const UNSUPPORTED_SYNTAX = /\bnew\s+Function\s*\(/;

export function stripComments(source) {
	const out = source.split('');
	let frame = 'code';
	for (let index = 0; index < source.length; index += 1) {
		const char = source[index];
		const next = source[index + 1] ?? '';
		if (frame === 'line') {
			if (char === '\n') frame = 'code';
			else out[index] = ' ';
			continue;
		}
		if (frame === 'block') {
			out[index] = char === '\n' ? '\n' : ' ';
			if (char === '*' && next === '/') {
				out[index + 1] = ' ';
				frame = 'code';
				index += 1;
			}
			continue;
		}
		if (frame === 'single' || frame === 'double' || frame === 'template') {
			if (char === '\\') {
				index += 1;
				continue;
			}
			if (
				(frame === 'single' && char === "'") ||
				(frame === 'double' && char === '"') ||
				(frame === 'template' && char === '`')
			) {
				frame = 'code';
			}
			continue;
		}
		if (char === '/' && next === '/') {
			out[index] = ' ';
			frame = 'line';
			index += 1;
			continue;
		}
		if (char === '/' && next === '*') {
			out[index] = ' ';
			out[index + 1] = ' ';
			frame = 'block';
			index += 1;
			continue;
		}
		if (char === "'") frame = 'single';
		else if (char === '"') frame = 'double';
		else if (char === '`') frame = 'template';
	}
	return out.join('');
}

function blankStrings(source) {
	return source
		.replace(/'(?:[^'\\]|\\.)*'/g, "''")
		.replace(/"(?:[^"\\]|\\.)*"/g, '""')
		.replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

export function analyzeSource(path, source) {
	const code = stripComments(source);
	const specifiers = [];
	const globs = [];
	const reads = [];
	const opaque = [];
	for (const pattern of [
		STATIC_SPECIFIER,
		EXPORT_SPECIFIER,
		DYNAMIC_SPECIFIER,
		CSS_IMPORT_SPECIFIER,
		REQUIRE_SPECIFIER,
	]) {
		pattern.lastIndex = 0;
		for (const match of code.matchAll(pattern)) if (match[1]) specifiers.push(match[1]);
	}
	for (const pattern of [GLOB_SPECIFIER]) {
		pattern.lastIndex = 0;
		for (const match of code.matchAll(pattern)) globs.push(match[1]);
	}
	for (const pattern of [READ_SPECIFIER, URL_SPECIFIER]) {
		pattern.lastIndex = 0;
		for (const match of code.matchAll(pattern)) reads.push(match[1]);
	}
	const withoutLiterals = blankStrings(code);
	if (DYNAMIC_UNRESOLVED.test(withoutLiterals)) opaque.push('non-literal dynamic import');
	if (REQUIRE_UNRESOLVED.test(withoutLiterals)) opaque.push('non-literal require');
	if (GLOB_UNRESOLVED.test(withoutLiterals)) opaque.push('non-literal import.meta.glob');
	if (CHILD_PROCESS.test(code)) opaque.push('child process');
	if (DIRECTORY_READ.test(code)) opaque.push('directory enumeration');
	if (GIT_READ.test(code)) opaque.push('git read');
	if (UNSUPPORTED_SYNTAX.test(code)) opaque.push('unsupported syntax');
	if (!path.endsWith('.test.ts') && READ_UNRESOLVED.test(withoutLiterals)) {
		opaque.push('non-literal file read');
	}
	return { specifiers, globs, reads, opaque };
}

function stripQuery(specifier) {
	const query = specifier.search(/[?#]/);
	return query === -1 ? specifier : specifier.slice(0, query);
}

function normalize(path) {
	return posix.normalize(path).replace(/^\.\//, '');
}

export function createSourceGraph(root, entries) {
	const files = new Set(entries.map((entry) => entry.path));
	const packageManifests = new Map();
	const sources = new Map();
	const dependents = new Map();
	const edges = [];

	function read(path) {
		if (!sources.has(path)) {
			try {
				const content = readFileSync(join(root, path));
				sources.set(path, content.byteLength > MAX_SOURCE_BYTES ? null : content.toString('utf8'));
			} catch {
				sources.set(path, null);
			}
		}
		return sources.get(path);
	}

	function resolveFile(base) {
		if (files.has(base)) return base;
		const candidates = [base];
		if (/\.(?:js|mjs)$/.test(base)) candidates.push(base.replace(/\.(?:js|mjs)$/, ''));
		for (const stem of candidates) {
			for (const extension of EXTENSIONS) {
				const candidate = `${stem}${extension}`;
				if (files.has(candidate)) return candidate;
			}
			for (const extension of EXTENSIONS) {
				const candidate = `${stem}/index${extension}`;
				if (files.has(candidate)) return candidate;
			}
		}
		return null;
	}

	function packageExport(packageName, subpath) {
		if (!packageManifests.has(packageName)) {
			const path = `packages/${packageName}/package.json`;
			if (!files.has(path)) {
				packageManifests.set(packageName, null);
			} else {
				try {
					packageManifests.set(packageName, JSON.parse(read(path)));
				} catch {
					packageManifests.set(packageName, null);
				}
			}
		}
		const manifest = packageManifests.get(packageName);
		if (!manifest) return null;
		const entry = manifest.exports?.[subpath];
		const relative = typeof entry === 'string' ? entry : (entry?.types ?? entry?.default);
		if (!relative) return null;
		return resolveFile(normalize(`packages/${packageName}/${relative}`));
	}

	function resolveSpecifier(importer, specifier) {
		const target = stripQuery(specifier);
		if (target === '$lib') return resolveFile('apps/editor/src/lib/index');
		if (target.startsWith('$lib/')) {
			return resolveFile(normalize(`apps/editor/src/lib/${target.slice('$lib/'.length)}`));
		}
		if (target.startsWith('.')) {
			return resolveFile(normalize(posix.join(posix.dirname(importer), target)));
		}
		if (target.startsWith('@portfolio/')) {
			const rest = target.slice('@portfolio/'.length);
			const slash = rest.indexOf('/');
			const name = slash === -1 ? rest : rest.slice(0, slash);
			const subpath = slash === -1 ? '.' : `./${rest.slice(slash + 1)}`;
			return packageExport(name, subpath);
		}
		return null;
	}

	function expandGlob(pattern) {
		const base = pattern.replace(/^\//, '');
		const normalized = normalize(posix.join(posix.dirname('/x'), base)).replace(/^\/+/, '');
		const matches = [...files].filter((path) => matchesGlob(path, normalized));
		return matches;
	}

	for (const entry of entries) {
		if (!TEXT.test(entry.path)) {
			// A binary or unknown source is not safely inspectable by this parser.
			// Treat it as an opaque input instead of selecting as if it were inert.
			entry.opaque = ['unavailable source bytes'];
			entry.resolvedCount = 0;
			continue;
		}
		const source = read(entry.path);
		if (source === null) {
			entry.opaque = ['unavailable source bytes'];
			entry.resolvedCount = 0;
			continue;
		}
		const analysis = analyzeSource(entry.path, source);
		const resolved = [];
		const unresolved = [];
		for (const specifier of analysis.specifiers) {
			const target = resolveSpecifier(entry.path, specifier);
			if (target) resolved.push({ target, kind: 'import' });
			else if (
				specifier.startsWith('.') ||
				specifier.startsWith('$lib/') ||
				specifier === '$lib' ||
				specifier.startsWith('@portfolio/')
			) {
				unresolved.push(specifier);
			}
		}
		for (const glob of analysis.globs) {
			for (const target of expandGlob(glob)) resolved.push({ target, kind: 'glob' });
		}
		for (const path of analysis.reads) {
			if (path.startsWith('.')) {
				const target = resolveFile(normalize(posix.join(posix.dirname(entry.path), path)));
				if (target) resolved.push({ target, kind: 'read' });
			} else if (files.has(path)) {
				resolved.push({ target: path, kind: 'read' });
			}
		}
		for (const { target, kind } of resolved) {
			if (target === entry.path) continue;
			edges.push({ from: entry.path, to: target, kind });
			if (!dependents.has(target)) dependents.set(target, new Set());
			dependents.get(target).add(entry.path);
		}
		entry.unresolved = unresolved;
		entry.opaque = [
			...analysis.opaque,
			...(unresolved.length > 0 ? ['unresolved dependency'] : []),
		];
		entry.resolvedCount = resolved.length;
	}

	function testsReaching(changedPaths, testPaths) {
		const tests = new Set();
		const seen = new Set();
		const pending = [...changedPaths];
		while (pending.length > 0) {
			const path = pending.pop();
			if (seen.has(path)) continue;
			seen.add(path);
			if (testPaths.has(path)) tests.add(path);
			for (const dependent of dependents.get(path) ?? []) {
				if (!seen.has(dependent)) pending.push(dependent);
			}
		}
		return tests;
	}

	function dependenciesOf(path) {
		return edges.filter((edge) => edge.from === path).map((edge) => edge.to);
	}

	function opaqueOf(path) {
		const entry = entries.find((candidate) => candidate.path === path);
		return entry?.opaque ?? [];
	}

	function opaqueClosure(path) {
		const facts = new Set();
		const seen = new Set();
		const pending = [path];
		while (pending.length > 0) {
			const current = pending.pop();
			if (seen.has(current)) continue;
			seen.add(current);
			for (const fact of opaqueOf(current)) facts.add(fact);
			for (const dependency of dependenciesOf(current)) pending.push(dependency);
		}
		return [...facts].sort();
	}

	return {
		files,
		edges,
		dependents,
		testsReaching,
		dependenciesOf,
		opaqueOf,
		opaqueClosure,
		resolveSpecifier,
		resolveFile,
	};
}

export function graphDigest(graph) {
	return sha256(
		graph.edges
			.map((edge) => `${edge.from}\0${edge.to}\0${edge.kind}`)
			.sort()
			.join('\n'),
	);
}

export { dirname };
