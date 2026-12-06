import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { stripComments } from '../../helpers/import-closure';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { createEmptyWallFirstLayoutDocument, validateWallFirstLayoutDocument } from '@portfolio/layout-core/wall';

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../src');
const libRoot = resolve(srcRoot, 'lib');
const editorRoot = resolve(srcRoot, '..');
const packagesRoot = resolve(srcRoot, '../../../packages');
const layoutDir = resolve(packagesRoot, 'layout-core/src');

/**
 * T1.P02.S05 — the retired legacy Layout document surface.
 *
 * Every name here was a live module, type, function or export before this
 * slice; none may return. The check is single-sourced in this one predicate so
 * the positive control (a synthetic reintroduction is detected) and the absence
 * proof cannot disagree about the grammar.
 *
 * `LayoutDocument` and `validateLayoutDocument` are deliberately absent: ML1's
 * format-13 Level surface gives both names a new, unrelated meaning. The retired
 * import paths stay in the grammar, so an old layout-types import is still
 * refused.
 */
const RETIRED_LAYOUT_FILES = ['layout-types.ts', 'layout-codec.ts', 'layout-room-frame.ts', 'layout-portals.ts'] as const;
const RETIRED_LAYOUT_SYMBOLS = [
	'LayoutFloor',
	'LayoutRoom',
	'LayoutRoomFrame',
	'compileLayoutGeometry',
	'legacyCompilerSource',
	'createEmptyLayoutDocument',
	'parseLayoutDocumentJson',
	'serializeLayoutDocument',
	'validateLayoutRoomGeometry',
	'validateLayoutDocumentGeometry',
	'deriveLayoutRoomFrame',
	'layoutRoomPoint',
	'layoutRoomLocalPoint',
	'normalizeLayoutRoomYaw',
	'projectLayoutPortalRelations',
	'portalOpeningHasRoomPair',
	'LayoutIssue',
	'LayoutValidationResult',
	'LayoutDocumentValidationResult',
	'validateLineRoom'
] as const;
const RETIRED_MENTION = new RegExp(
	`\\b(?:${RETIRED_LAYOUT_SYMBOLS.join('|')})\\b|from\\s+['\"][^'\"]*/?(?:${RETIRED_LAYOUT_FILES.join('|')})(?:\\.ts)?['\"]`
);

/**
 * Retired-name mentions in **code**, not prose: comments legitimately explain
 * what was retired, so the shared `stripComments` reader runs first (one parser
 * for this grammar, per the test manual's rule 7).
 */
function retiredMentions(source: string): string[] {
	return [...stripComments(source).matchAll(new RegExp(RETIRED_MENTION, 'g'))].map((match) => match[0]);
}

const COMPILER_FILES = readdirSync(layoutDir)
	.filter((name) => name.startsWith('layout-geometry') && name.endsWith('.ts') && !name.endsWith('.test.ts'))
	.map((name) => resolve(layoutDir, name));

/**
 * The renderer-side consumers of the shared compiled-geometry contract.
 *
 * PR #115 removed the editor Plan viewport, the editor 3D Layout scene and the
 * Chopin `LayoutMuseumShell`, so the visitor 3D shell is the surviving
 * consumer. The invariant is unchanged: a consumer renders compiled geometry
 * and never re-samples it.
 */
const CONSUMER_FILES = ['lib/visitor/VisitorLayoutShell.svelte'].map((relative) =>
	resolve(srcRoot, relative)
);

const IMPORT_SPECIFIER = /from\s+['"]([^'"]+)['"]|(?:import\s*\(?|require\s*\()\s*['"]([^'"]+)['"]/g;

/**
 * Renderer, editor and browser-global coupling in one predicate — the
 * `$lib/layout` modules are the renderer-free geometry layer the visitor 3D
 * shell consumes.
 */
const RENDERER_OR_BROWSER_COUPLING =
	/from\s+['"](three|svelte|@threlte|\$app)['"]|\$lib\/(editor|museum)|\bdocument\.|\bwindow\./;

function walk(dir: string): string[] {
	const entries = readdirSync(dir).map((name) => resolve(dir, name));
	const files: string[] = [];
	for (const entry of entries) {
		const stat = statSync(entry);
		if (stat.isDirectory()) files.push(...walk(entry));
		else if (stat.isFile()) files.push(entry);
	}
	return files;
}

const ALL_SOURCE_FILES = walk(libRoot).filter(
	(file) => !file.includes('.test.') && ['.ts', '.svelte'].includes(extname(file))
);
const PACKAGE_SOURCE_FILES = walk(layoutDir).filter((file) => file.endsWith('.ts'));

function sourceOf(file: string): string {
	return readFileSync(file, 'utf8');
}

function importSpecifiers(source: string): string[] {
	return [...source.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? match[2] ?? '');
}

function packageFilesDefining(signature: string): string[] {
	return PACKAGE_SOURCE_FILES.filter((file) => sourceOf(file).includes(signature)).map((file) => file.slice(layoutDir.length + 1));
}

describe('[cap:layout.canonical-compiler core] G1 geometry boundary', () => {
	it('keeps layout-core independent of all portfolio packages', () => {
		const forbidden = (source: string) => importSpecifiers(stripComments(source)).filter((specifier) => specifier.startsWith('@portfolio/'));
		expect(forbidden("import { shape } from '@portfolio/geometry-core';")).toEqual(['@portfolio/geometry-core']);
		for (const file of PACKAGE_SOURCE_FILES) expect(forbidden(sourceOf(file)), file).toEqual([]);
	});

	it('exposes the wall-first layout contract directly from layout-core', () => {
		const document = createEmptyWallFirstLayoutDocument();
		expect(validateWallFirstLayoutDocument(document).success).toBe(true);
		expect(compileWallFirstLayoutGeometry(document).issues).toEqual([]);
	});

	it('retires the legacy Layout document surface completely (T1.P02.S05)', () => {
		for (const file of RETIRED_LAYOUT_FILES) {
			expect(existsSync(resolve(layoutDir, file)), `${file} must stay deleted`).toBe(false);
		}
		// Every graph the plan names: the shared packages, the editor source and
		// tests, and the perf harness that consumes the same compiler.
		const roots = [
			layoutDir,
			resolve(packagesRoot, 'project-model/src'),
			resolve(packagesRoot, 'camera-core/src'),
			resolve(editorRoot, 'src'),
			resolve(editorRoot, 'tests'),
			resolve(editorRoot, 'perf')
		];
		const offenders: string[] = [];
		for (const root of roots) {
			for (const file of walk(root)) {
				if (!['.ts', '.svelte'].includes(extname(file))) continue;
				// This gate names every retired symbol by construction.
				if (file.endsWith('layout-geometry-boundary.arch.test.ts')) continue;
				const mentions = retiredMentions(sourceOf(file));
				if (mentions.length > 0) offenders.push(`${file}: ${[...new Set(mentions)].join(', ')}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	it('keeps the retirement predicate discriminating (positive controls)', () => {
		// The absence proof above is only meaningful if the same predicate fires on
		// each retired form: a type reference, an import of a retired module and a
		// named function call.
		expect(retiredMentions("import type { LayoutRoom } from './layout-types';")).not.toEqual([]);
		expect(retiredMentions("import { compileLayoutGeometry } from '@portfolio/layout-core';")).not.toEqual([]);
		expect(retiredMentions('const frame = deriveLayoutRoomFrame(room);')).not.toEqual([]);
		expect(retiredMentions("import type { LayoutValidationResult } from '@portfolio/layout-core';")).not.toEqual([]);
		// …and stays quiet on the live wall-first vocabulary it must not confuse
		// with the retired surface.
		expect(retiredMentions("import type { LayoutDocumentIssue } from './layout-issue';")).toEqual([]);
		expect(retiredMentions('compileWallFirstLayoutGeometry(document)')).toEqual([]);
		expect(retiredMentions('LayoutDocumentWallFirst')).toEqual([]);
		expect(retiredMentions('WallFirstLayoutValidationResult')).toEqual([]);
		expect(retiredMentions('LayoutIssueRecord')).toEqual([]);
	});

	it('keeps the compiler graph free of editor, Svelte, Three, and browser imports', () => {
		// H3 §3/§4: `robust-predicates` is the single approved external runtime
		// dependency, quarantined to exactly the one `orientXZ` adapter module;
		// every other layout-core file must be dependency-free.
		const approvedExternalByFile = new Map<string, ReadonlySet<string>>([
			['geometry/robust-orientation.ts', new Set(['robust-predicates'])]
		]);
		for (const file of PACKAGE_SOURCE_FILES) {
			const fileName = file.slice(layoutDir.length + 1);
			const approvedExternal = approvedExternalByFile.get(fileName) ?? new Set<string>();
			const source = sourceOf(file);
			for (const specifier of importSpecifiers(source)) {
				// The live editor tree is `$lib/authoring/`; layout-core stays free of
				// editor machinery (and of the deleted `$lib/editor/` name).
				expect(specifier.startsWith('$lib/authoring')).toBe(false);
				expect(specifier.startsWith('$lib/museum')).toBe(false);
				expect(specifier).not.toMatch(/^(svelte|three|@threlte|\$app)/);
				if (specifier.startsWith('.') || specifier.startsWith('$lib/types')) continue;
				expect(approvedExternal.has(specifier), `${fileName} imports '${specifier}'`).toBe(true);
			}
		}
	});

	it('defines each geometry kernel exactly once, under layout-core', () => {
				expect(packageFilesDefining('export function sampleSegment(')).toEqual([
			'geometry/curve/samples.ts'
		]);
		expect(packageFilesDefining('export function compileWallFirstLayoutGeometry')).toEqual(['geometry/compiler.ts']);
		// One compiler entry, one compiler source: the legacy adapter is gone.
		expect(packageFilesDefining('export function compileLayoutGeometrySource')).toEqual(['geometry/compiler.ts']);
		expect(packageFilesDefining('export function splitWallAroundOpenings')).toEqual(['geometry/openings.ts']);
		expect(packageFilesDefining('export function splitSampledWallAroundOpenings')).toEqual(['geometry/openings.ts']);
		expect(packageFilesDefining('export function buildArchProfile')).toEqual(['geometry/openings.ts']);
	});

	it('keeps one adaptive flattening core and one Wall-centerline read seam (P23.11 slice 2)', () => {
		// Moved here from `layout-curve-read-path.test.ts` at WP3T (§7.6 area 6):
		// it is a source-level ownership claim, so the unconditional arch lane owns
		// it instead of leaving it beside the behavioral read-path cases in fast.
		// The `export function sampleSegment` half of the original claim stays in
		// the kernel test above, which already asserts the stronger per-file
		// version of it; re-asserting a call-site count here would be a second
		// pattern for one invariant.
		expect(packageFilesDefining('function adaptiveParameters(')).toEqual([
			'geometry/curve/bezier.ts'
		]);
		const compilerSource = ['compiler.ts', 'rooms.ts', 'physical-walls.ts', 'delta-builders.ts']
			.map((name) => sourceOf(resolve(layoutDir, 'geometry', name)))
			.join('\n');
		// The compiler reads Wall centerline geometry through the one adapter and
		// never compiles a curve itself: a second sampler here is the defect.
		expect(compilerSource).toContain('wallCenterlineSegment(');
		expect(compilerSource).not.toContain('compileAutoBezierAnchors');
		expect(compilerSource).not.toContain('spansToCubics');
	});

	it('keeps every $lib/layout module free of renderer, editor, and browser coupling', () => {
		// The layer holds only pure geometry: the mesh builder's phase modules,
		// the three unfold modules (development preparation, inverse picking and
		// sheet Opening drag mapping) and the face frame. Browser-facing session
		// stores live under `$lib/authoring/layout`, so this boundary keeps
		// forbidding animation and browser APIs.
		const layoutFiles = ALL_SOURCE_FILES.filter((file) => file.startsWith(`${libRoot}/layout/`));
		expect(layoutFiles.map((file) => file.slice(libRoot.length + 1))).toEqual([
			// T1 R's strip build and its inverse pick: geometry and a ray in, panels
			// and a hit out — no renderer, session store or browser API.
			'layout/room-unroll-pick.ts',
			'layout/room-unroll.ts',
			// X2's pure Junction seam derivation: compiled geometry in, seam faces out.
			// No renderer, editor state or browser API.
			'layout/wall-cutaway-seams.ts',
			'layout/wall-face.ts',
			'layout/wall-mesh-corners.ts',
			'layout/wall-mesh-emit.ts',
			'layout/wall-mesh-geometry.ts',
			'layout/wall-mesh-room.ts',
			'layout/wall-mesh-sections.ts',
			'layout/wall-mesh-standalone.ts',
			// V2a's top-face seam: profile values in, one ruled quad out.
			'layout/wall-mesh-top.ts',
			'layout/wall-mesh-types.ts',
			'layout/wall-mount-facets.ts',
			'layout/wall-unfold-opening-drag.ts',
			'layout/wall-unfold-pick.ts',
			'layout/wall-unfold.ts'
		]);
		for (const file of layoutFiles) {
			expect(sourceOf(file), file.slice(libRoot.length + 1)).not.toMatch(
				RENDERER_OR_BROWSER_COUPLING
			);
		}
	});

	it('removes all retired resampling helpers', () => {
		for (const signature of [
			'projectPointToDraftSegment',
			'openingSamplePolyline',
			'segmentPointAtOffset',
			'buildLayoutArchitectureModel'
		]) {
			expect(ALL_SOURCE_FILES.filter((file) => sourceOf(file).includes(signature))).toEqual([]);
		}
	});

	it('renders every consumer from compiled geometry without independent resampling', () => {
		for (const file of CONSUMER_FILES) {
			const source = sourceOf(file);
			expect(source).not.toContain('buildLayoutArchitectureModel');
			expect(source).not.toContain('buildLayoutPreviewModel');
			expect(source).not.toContain('splitWallAroundOpenings(');
			expect(source).not.toContain('buildArchProfile(');
			expect(source).not.toContain('sampleSegment(');
		}
	});

	it('keeps the retained Plan hit resolver on the shared compiled-query contract', () => {
		// `plan-hit` moved to `lib/authoring/layout/plan-hit.ts` (§4.3 RETAIN).
		// Its callers no longer reach it through a `$lib/layout` facade, so the
		// claim is now about the resolver's own imports: it resolves against
		// compiled query records and never re-derives geometry from the document.
		const planHitSource = sourceOf(resolve(srcRoot, 'lib/authoring/layout/plan-hit.ts'));
		expect(planHitSource).toContain('projectPointToSpans');
		expect(planHitSource).toContain('CompiledLayoutQueryGeometry');
		expect(planHitSource).not.toContain('sampleSegment(');
	});

	it('keeps duplicate topology at the canonical gate and codec ingestion structural (P23B.3a S8)', () => {
		const duplicateSource = sourceOf(resolve(layoutDir, 'plan/duplicate/objects.ts'));
		expect(duplicateSource).toContain('validateWallFirstTopology(structural.document');
		expect(duplicateSource).not.toContain('classifyWallIntersection(');
		expect(duplicateSource).not.toContain('validateBatchWallTopology');

		const codecSource = readdirSync(resolve(layoutDir, 'wall/codec'))
			.filter((name) => name.endsWith('.ts'))
			.map((name) => sourceOf(resolve(layoutDir, 'wall/codec', name)))
			.join('\n');
		expect(importSpecifiers(codecSource)).not.toContain('./layout-wall-first-precision');
		expect(codecSource).not.toMatch(
			/\b(?:validateWallFirstTopology|detectWallCurveTopologyCrossings|classifyWallIntersection)\s*\(/
		);
	});
});
