/**
 * ML0 — the subject-base ratchet.
 *
 * C1 is only enforceable if a future consumer cannot quietly reintroduce the
 * single-datum read. This shrink-only `test:arch` ratchet freezes two facts:
 *
 * 1. **No `floors[0]`.** A compiled document-level first floor is not a subject's
 *    datum. `room/floor-support/floor.ts` keeps it because it *defines* the
 *    documented project datum (`layoutDatumElevation`, the support of last
 *    resort); every other reader asks `floorDatumOf`/`subjectBaseY`.
 * 2. **One active-datum owner list.** `layoutDatumElevation` / `layoutDatumMeters`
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
 * The two rules above catch the compiled-data misread that ML0 closes.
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

describe('ML0 subject-base ratchet', () => {
	it('reads a compiled first floor only in the one document-datum definition', () => {
		expect(filesReading(/\.floors\[0\]/)).toEqual([...FLOOR_INDEX_OWNERS].sort());
	});

	it('never repairs a missing subject datum with a silent origin', () => {
		// The one total policy is `subjectBaseReader`; it is allowed to answer the
		// origin and says so once. A `?? 0` after a `subjectBaseY` or `floorDatumOf`
		// read is a second, silent policy that would place a raised subject on the
		// origin — exactly the X0 defect ML0 closes.
		expect(filesReading(/subjectBaseY\([^;]*?\)\s*\?\?\s*0/)).toEqual([]);
		expect(filesReading(/floorDatumOf\([^;]*?\)\s*\?\?\s*0/)).toEqual([]);
	});

	it('reads the active datum only in its frozen owner list', () => {
		expect(filesReading(/layoutDatumElevation|layoutDatumMeters/)).toEqual(
			[...ACTIVE_DATUM_OWNERS].sort(),
		);
	});
});
