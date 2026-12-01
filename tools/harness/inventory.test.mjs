import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inventoryDifferences } from './inventory.mjs';

const file = (path) => ({ project: 'editor', path });
const testCase = (id) => ({ project: 'editor', id });

test('equal inventories have no differences, whatever the order', () => {
	const left = { files: [file('a'), file('b')], cases: [testCase('a#1'), testCase('b#1')] };
	const right = { files: [file('b'), file('a')], cases: [testCase('b#1'), testCase('a#1')] };
	assert.deepEqual(inventoryDifferences(left, right), []);
});

test('a missing file, a missing case and a duplicated case are each reported', () => {
	const left = { files: [file('a'), file('b')], cases: [testCase('a#1'), testCase('b#1')] };
	const right = {
		files: [file('a'), file('c')],
		cases: [testCase('a#1'), testCase('a#1'), testCase('c#1')],
	};
	assert.deepEqual(inventoryDifferences(left, right), [
		'file only in the first: editor b',
		'file only in the second: editor c',
		'case editor a#1: 1 vs 2',
		'case editor b#1: 1 vs 0',
		'case editor c#1: 0 vs 1',
	]);
});
