/**
 * ML0 — the subject-base ratchet.
 *
 * C1 is only enforceable if a future consumer cannot quietly reintroduce the
 * single-datum read. This shrink-only `test:arch` ratchet freezes three facts:
 *
 * 1. **No `floors[0]`.** A compiled document-level first floor is not a subject's
 *    datum. `room/floor-support/floor.ts` keeps it because it *defines* the
 *    documented project datum (`layoutDatumElevation`, the support of last
 *    resort); every other reader asks `floorDatumOf`/`subjectBaseY`.
 * 2. **One Floor→datum lookup.** Any statement that pairs the compiled Floor
 *    table with a height is a second subject base, whatever its syntax: a
 *    `new Map(floors.map(...))`, a `floors.find(...)?.elevation`, or an ad-hoc
 *    lookup. Only `subject-base.ts` (which defines the index), the compiler that
 *    *writes* the table and the document-datum definition may do it.
 * 3. **One active-datum owner list.** `layoutDatumElevation` / `layoutDatumMeters`
 *    are view-fact reads used for the Plan cut, the Sheet and the creation plane.
 *    The list below is every production consumer; adding one fails, and removing
 *    one requires shrinking this list in the same change.
 *
 * The lists are exact sets, not maxima: a stale entry fails too, so they cannot
 * quietly grow back.
 *
 * Deliberately not ratcheted here: `domain.datumMeters` itself. It is the
 * working datum by design and is read by the Case, marks and instruments that
 * legitimately place things on the working plane; ML6a owns its session split.
 * The rules above catch the compiled-data misread that ML0 closes.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const SCANNED_ROOTS = [
	'packages/layout-core/src',
	'packages/project-model/src',
	'apps/editor/src',
] as const;
const SOURCE_EXTENSIONS = ['.ts', '.svelte'] as const;

/** The one file allowed to read the document-level first floor. */
const FLOOR_INDEX_OWNERS = new Set(['packages/layout-core/src/room/floor-support/floor.ts']);

/**
 * The only statements allowed to pair the compiled Floor table with a height.
 *
 * - `subject-base.ts` defines the one index and the one lookup.
 * - `physical-walls.ts` *writes* the compiled table when a delta moves a Floor;
 *   it is the compiler, not a consumer.
 * - `floor-support/floor.ts` defines the documented document datum.
 *
 * The ML2 generation digest walks compiled Floors in `generation.ts`; it reads a
 * record's own `elevation` rather than pairing the table with a height, so it is
 * not a table lookup and is not allowlisted here.
 */
const FLOOR_DATUM_OWNERS = new Set([
	'packages/layout-core/src/geometry/physical-walls.ts',
	'packages/layout-core/src/geometry/subject-base.ts',
	'packages/layout-core/src/room/floor-support/floor.ts',
]);

/** Every production read of the active (working) datum. */
const ACTIVE_DATUM_OWNERS = new Set([
	'packages/layout-core/src/room/floor-support/floor.ts',
	'packages/layout-core/src/room/index.ts',
	'packages/layout-core/src/room/floor-support.ts',
	'packages/project-model/src/scene-planning/support.ts',
	'apps/editor/src/lib/authoring/stage/source-admission.ts',
]);

function sourceFiles(root: string): string[] {
	const files: string[] = [];
	const walk = (directory: string): void => {
		for (const entry of readdirSync(directory)) {
			const path = join(directory, entry);
			const stat = statSync(path);
			if (stat.isDirectory()) {
				walk(path);
				continue;
			}
			if (SOURCE_EXTENSIONS.some((extension) => entry.endsWith(extension))) files.push(path);
		}
	};
	walk(join(REPOSITORY_ROOT, root));
	return files;
}

function filesReading(pattern: RegExp, roots: readonly string[] = SCANNED_ROOTS): string[] {
	const matches = new Set<string>();
	for (const root of roots) {
		for (const path of sourceFiles(root)) {
			if (!pattern.test(readFileSync(path, 'utf8'))) continue;
			matches.add(path.slice(REPOSITORY_ROOT.length).replaceAll('\\', '/'));
		}
	}
	return [...matches].sort();
}

/**
 * Files where one statement names the compiled Floor table and then reads a
 * height off it. Whitespace is normalized so a multi-line statement counts as
 * one, and `[^;]` bounds the window to that statement.
 */
function filesWithFloorDatumLookup(): string[] {
	const pattern = /\.floors[^;]{0,300}\.elevation|\.elevation[^;]{0,300}\.floors/;
	const matches = new Set<string>();
	for (const root of SCANNED_ROOTS) {
		for (const path of sourceFiles(root)) {
			const source = readFileSync(path, 'utf8').replace(/\s+/g, ' ');
			if (!pattern.test(source)) continue;
			matches.add(path.slice(REPOSITORY_ROOT.length).replaceAll('\\', '/'));
		}
	}
	return [...matches].sort();
}

describe('ML0 subject-base ratchet', () => {
	it('reads a compiled first floor only in the one document-datum definition', () => {
		expect(filesReading(/\.floors\[0\]/)).toEqual([...FLOOR_INDEX_OWNERS].sort());
	});

	it('indexes a compiled Floor datum only in the module that defines the index', () => {
		// A direct Floor-based lift is a second subject base even when it never
		// writes `?? 0`: the table is the authority, and ML11b would have to edit
		// every such consumer. The set is exact, so a stale allowlist entry fails.
		expect(filesWithFloorDatumLookup()).toEqual([...FLOOR_DATUM_OWNERS].sort());
	});

	it('never repairs a missing subject datum with a silent origin', () => {
		// The one total policy is `subjectBaseReader`; it is allowed to answer the
		// origin and says so once. A `?? 0` after a scalar or indexed read is a
		// second, silent policy that would place a raised subject on the origin —
		// exactly the X0 defect ML0 closes. The reader is total, so even its own
		// `?? 0` is a policy this ratchet refuses.
		expect(filesReading(/subjectBaseY\([^;]*?\)\s*\?\?\s*0/)).toEqual([]);
		expect(filesReading(/floorDatumOf\([^;]*?\)\s*\?\?\s*0/)).toEqual([]);
		expect(filesReading(/baseOf\([^;]*?\)\s*\?\?\s*0/)).toEqual([]);
	});

	it('reads the active datum only in its frozen owner list', () => {
		expect(filesReading(/layoutDatumElevation|layoutDatumMeters/)).toEqual(
			[...ACTIVE_DATUM_OWNERS].sort(),
		);
	});
});
