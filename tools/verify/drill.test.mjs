import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runDrill } from './drill.mjs';

test('the scratch drill executes verification and renders the incident artifacts', async (t) => {
	const out = mkdtempSync(join(tmpdir(), 'verify-drill-report-'));
	t.after(() => rmSync(out, { recursive: true, force: true }));
	const results = await runDrill(out);
	assert.equal(results.filter(({ kind }) => kind === 'EXECUTED').length, 6);
	assert.equal(results.filter(({ kind }) => kind === 'RENDERED').length, 1);
	assert.match(readFileSync(join(out, 'issue.md'), 'utf8'), /is quarantined/);
	assert.match(readFileSync(join(out, 'revert-pr.md'), 'utf8'), /Revert the red-main commit/);
});
