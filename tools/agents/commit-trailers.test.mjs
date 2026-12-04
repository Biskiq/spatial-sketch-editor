import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attributionFindings, formatFindings } from './commit-trailers.mjs';

const message = (body, sha = 'deadbeef') => [{ sha, body }];

test('a Codebuff co-author trailer fails', () => {
	const findings = attributionFindings(
		message('feat: x\n\nCo-Authored-By: Codebuff <noreply@codebuff.com>\n'),
	);
	assert.equal(findings.length, 1);
	assert.match(findings[0].line, /Codebuff/);
});

test('a generated-with credit fails with or without the robot emoji', () => {
	const findings = attributionFindings(
		message(
			'fix: y\n\n🤖 Generated with Codebuff\nCo-Authored-By: Claude <noreply@anthropic.com>\n',
		),
	);
	assert.equal(findings.length, 2);
});

test('a human co-author stays legal', () => {
	const findings = attributionFindings(
		message('fix: z\n\nCo-Authored-By: Ada Lovelace <ada@example.com>\n'),
	);
	assert.deepEqual(findings, []);
});

test('prose that mentions generation without a product identity stays legal', () => {
	const findings = attributionFindings(
		message('Generated with the codec fixture, not by hand.\n\nNo trailers here.\n'),
	);
	assert.deepEqual(findings, []);
});

test('findings name the commit and the line to remove', () => {
	const findings = attributionFindings(
		message('Co-Authored-By: Cursor <bot@cursor.sh>', 'abc123456789'),
	);
	const formatted = formatFindings(findings);
	assert.match(formatted, /^abc123456789/);
	assert.match(formatted, /agent attribution trailer/);
});
