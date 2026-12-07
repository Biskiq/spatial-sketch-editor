// @vitest-environment jsdom
/**
 * LF2 — presentation is separate from optical computation.
 *
 * The display response (exposure and the highlight shoulder) is a uniform and a
 * presentation pass. It must never be an input to, or an invalidator of, an optical
 * product: no reflection, capture, shadow or PMREM module may import it, and the
 * presenter may not import them.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { EDITOR_ROOT } from '../../helpers/import-closure';

function walk(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) walk(full, out);
		else if (/\.(ts|svelte)$/.test(name)) out.push(full);
	}
	return out;
}

const RENDER = resolve(EDITOR_ROOT, 'src/lib/render');
const PRESENTATION = join(RENDER, 'presentation');
const OPTICAL = [
	'world-reflection.ts',
	'world-reflection-context.svelte.ts',
	'reflection-bindings.ts',
	'WorldReflectionScope.svelte',
	'world-environment.ts',
	'WorldEnvironment.svelte',
	'shadow-invalidation.ts',
	'stage-neutral-lighting.ts',
	'sky-atmosphere.ts',
	'sky-background.ts'
].map((name) => join(RENDER, name));

describe('presentation boundary', () => {
	it.each(OPTICAL)('%s never imports the presentation layer', (path) => {
		expect(readFileSync(path, 'utf8')).not.toMatch(/presentation\//);
	});

	it('the presenter imports no optical, reflection, shadow or Scene-unit module', () => {
		for (const file of walk(PRESENTATION)) {
			const text = readFileSync(file, 'utf8');
			for (const forbidden of [
				'world-reflection',
				'reflection-bindings',
				'shadow-invalidation',
				'world-environment',
				'sky-atmosphere',
				'capture'
			]) {
				expect(text, `${file} imports ${forbidden}`).not.toMatch(
					new RegExp(`from '[^']*${forbidden}[^']*'`)
				);
			}
		}
	});

	it('exposure edits never touch optical identities', () => {
		const text = readFileSync(join(PRESENTATION, 'frame-presenter.ts'), 'utf8');
		expect(text).not.toMatch(/invalidate\w*Optical|requestCapture|captureJob|pmrem/i);
	});
});
