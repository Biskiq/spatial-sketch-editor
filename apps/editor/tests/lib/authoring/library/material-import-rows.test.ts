import { describe, expect, it } from 'vitest';
import type { RoleChoice } from '@portfolio/project-model/material-authoring';
import { importRowNote, importRowReadsAs } from '$lib/authoring/library/material-import-rows';

const base = { file: 'f', name: 'f.png', hash: 'sha256:0' } as unknown as Pick<RoleChoice, 'file' | 'name' | 'hash'>;
const choice = (rest: Partial<RoleChoice> & Pick<RoleChoice, 'role' | 'source'>): RoleChoice => ({ ...base, ...rest }) as RoleChoice;

describe('import sheet file rows (D11 wording)', () => {
	it('names a packed file by all three channels, whichever role is listed first', () => {
		for (const role of ['occlusion', 'roughness', 'metalness'] as const) {
			const packed = choice({ role, source: 'packed-orm', component: 'g' });
			expect(importRowReadsAs(packed)).toBe('Occlusion · Roughness · Metal');
			expect(importRowNote(packed)).toBe('packed R · G · B');
		}
		expect(importRowReadsAs(choice({ role: 'metalness', source: 'packed-rma' }))).toBe('Roughness · Metal · Occlusion');
	});

	it('uses PBR names and states where a normal direction came from', () => {
		expect([importRowReadsAs(choice({ role: 'color', source: 'alias' })), importRowNote(choice({ role: 'color', source: 'alias' }))]).toEqual(['Colour', 'sRGB base colour']);
		expect(importRowNote(choice({ role: 'normal', source: 'alias', convention: '+Y' }))).toBe('OpenGL (+Y) — from the name');
		expect(importRowNote(choice({ role: 'normal', source: 'alias', convention: '-Y' }))).toBe('DirectX (−Y) — from the name');
		expect(importRowNote(choice({ role: 'normal', source: 'alias', convention: '+Y', acknowledge: 'normal-convention' }))).toBe('generic name — Y direction not stated');
		expect([importRowReadsAs(choice({ role: 'roughness', source: 'gloss', invert: true })), importRowNote(choice({ role: 'roughness', source: 'gloss', invert: true }))]).toEqual(['Roughness', 'gloss, inverted to roughness']);
		expect([importRowReadsAs(choice({ role: 'metalness', source: 'alias', component: 'r' })), importRowNote(choice({ role: 'metalness', source: 'alias', component: 'r' }))]).toEqual(['Metal', 'reads R']);
	});
});
