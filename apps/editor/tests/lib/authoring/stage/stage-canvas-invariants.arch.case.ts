/**
 * Stage composition invariants: the Stage mounts no control object of its own,
 * and its one Canvas host stays shared with Visitor Preview.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { EDITOR_SRC, listSourceFiles, relativeToRepo, stripComments } from '../../../helpers/import-closure';

const STAGE_DIR = join(EDITOR_SRC, 'lib', 'authoring', 'stage');
const CANVAS = join(STAGE_DIR, 'shell', 'StageCanvas.svelte');
const STAGE_FILES = listSourceFiles(STAGE_DIR).filter((file) => /\.(svelte|ts)$/.test(file));

function codeOf(file: string): string {
	return stripComments(readFileSync(file, 'utf8'));
}

describe('Stage canvas invariants', () => {
	it('mounts no OrbitControls or TransformControls object', () => {
		const offenders = STAGE_FILES.filter((file) => /OrbitControls|TransformControls/.test(codeOf(file)));
		expect(offenders.map(relativeToRepo)).toEqual([]);
	});

	it('keeps CanvasHost the single Stage canvas host', () => {
		expect(codeOf(CANVAS)).toContain('<CanvasHost');
		const hosts = STAGE_FILES.filter((file) => /<CanvasHost\b/.test(codeOf(file)));
		expect(hosts.map(relativeToRepo)).toEqual([relativeToRepo(CANVAS)]);
		const canvases = STAGE_FILES.filter((file) => /<Canvas[\s>]/.test(codeOf(file)));
		expect(canvases.map(relativeToRepo)).toEqual([]);
	});
});
