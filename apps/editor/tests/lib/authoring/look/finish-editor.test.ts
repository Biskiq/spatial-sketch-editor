import { describe, expect, it } from 'vitest';
import {
	buildFinishEditorFields,
	editorColourModeEdits,
	editorColourValueEdits,
	editorMapToggleEdits,
	editorMappingKindEdits,
	editorMetalEdits,
	editorPatternEdits,
	editorReliefEdits,
	editorResetAllEdits,
	editorResetGroupEdits,
	editorSheenEdits,
	mapEditorRefusal,
	mergeDraftEdits,
	repairRoleMappingEdits
} from '$lib/authoring/look/finish-editor.svelte';
import { materialTreatmentFacts } from '$lib/content/material-presentation';
import { getMaterial, materialById } from '$lib/content/materials';
import { MATERIAL_PROFILE } from '@portfolio/project-model/materials';
import type { MaterialId } from '@portfolio/project-model/scene';

const facts = materialTreatmentFacts((id: MaterialId) => (materialById.has(id) ? getMaterial(id).label : id));
const emptyRecipes = new Map();

describe('Material editor facet (T2.S8 U6)', () => {
	it('projects pristine curated Finish with zero changes and ORM grouped into one row', () => {
		const fields = buildFinishEditorFields({
			source: { base: { catalogue: 'wood-oak-veneer' } },
			recipes: emptyRecipes,
			palette: [{ id: 'sage', name: 'Sage', color: '#7a8a70' }],
			entityKind: null,
			facts,
			materialLabel: 'Oak Veneer',
			curated: true
		});
		expect(fields.changeCount).toBe(0);
		expect(fields.changedGroups).toEqual([]);
		expect(fields.colour.mode).toBe('natural');
		expect(fields.colour.modes).toEqual(['natural', 'stained', 'painted']);
		expect(fields.relief.disabled).toBe(false);
		expect(fields.mapping.isModel).toBe(false);

		const ormRow = fields.raw.rows.find((r) => r.id === 'orm');
		expect(ormRow).toBeDefined();
		expect(ormRow!.roles).toContain('roughness');
		expect(ormRow!.roles).toContain('occlusion');
		// Toggling ORM emits one patch touching every role the image serves
		const disableOrm = editorMapToggleEdits(ormRow!.roles, false);
		expect(disableOrm.length).toBe(ormRow!.roles.length);
		expect(disableOrm.every((e) => e.op === 'disable')).toBe(true);
	});

	it('emits exact E4 patches for each field group and counts changes against baseRecipeOf', () => {
		const source = {
			base: { catalogue: 'wood-oak-veneer' as const },
			overrides: {
				roughness: 0.4,
				metalness: 0.25,
				normalScale: 1.5,
				color: '#224466' as const
			}
		};
		const fields = buildFinishEditorFields({
			source,
			recipes: emptyRecipes,
			palette: [],
			entityKind: 'model',
			facts,
			materialLabel: 'Oak Veneer',
			curated: false
		});
		expect(fields.sheen.changed).toBe(true);
		expect(fields.metal.changed).toBe(true);
		expect(fields.relief.changed).toBe(true);
		expect(fields.colour.changed).toBe(true);
		expect(fields.changeCount).toBe(4);
		expect(fields.mapping.isModel).toBe(true);
		// The catalogue's `target` mapping samples identity UV0 on a model.
		expect(fields.mapping.value).toBe('uv0');
		expect(fields.mapping.changed).toBe(false);

		expect(editorSheenEdits({ base: { catalogue: 'wood-oak-veneer' } }, emptyRecipes, facts, 0.7)).toEqual([
			expect.objectContaining({ field: 'roughness', op: 'set' })
		]);
		expect(editorMetalEdits({ base: { catalogue: 'wood-oak-veneer' } }, emptyRecipes, 0.5)).toEqual([
			{ field: 'metalness', op: 'set', value: 0.5 }
		]);
		expect(editorReliefEdits({ base: { catalogue: 'wood-oak-veneer' } }, emptyRecipes, 1.4)).toEqual([
			{ field: 'normalScale', op: 'set', value: 1.4 }
		]);
		expect(
			editorColourModeEdits({ base: { catalogue: 'wood-oak-veneer' } }, emptyRecipes, [{ id: 's1', name: 'Sage', color: '#7a8a70' }], 'stained')
		).toEqual([{ field: 'color', op: 'set', value: { slot: 's1' } }]);
		expect(
			editorColourValueEdits({ base: { catalogue: 'wood-oak-veneer' } }, emptyRecipes, facts, '#334455')
		).toEqual([{ field: 'color', op: 'set', value: '#334455' }]);
		expect(
			editorPatternEdits({ base: { catalogue: 'wood-oak-veneer' } }, emptyRecipes, { tileMeters: 0.6, angleDeg: 90 })
		).toEqual([
			expect.objectContaining({
				field: 'mapping',
				op: 'set',
				value: expect.objectContaining({
					metric: expect.objectContaining({ tileMeters: [0.6, 0.6] })
				})
			})
		]);
		expect(editorMappingKindEdits({ base: { catalogue: 'wood-oak-veneer' } }, emptyRecipes, 'uv1')).toEqual([
			expect.objectContaining({
				field: 'mapping',
				op: 'set',
				value: expect.objectContaining({ kind: 'uv', set: 1 })
			})
		]);

		// Reset single group vs reset all
		expect(editorResetGroupEdits(source, emptyRecipes, 'metal', fields.raw.rows)).toEqual([
			{ field: 'metalness', op: 'reset' }
		]);
		const resetAll = editorResetAllEdits(source);
		expect(resetAll.length).toBe(4);
		expect(resetAll.every((e) => e.op === 'reset')).toBe(true);
	});

	it('disables Relief when normal map is off and maps E4 refusal codes to copy', () => {
		const fields = buildFinishEditorFields({
			source: {
				base: { catalogue: 'wood-oak-veneer' },
				overrides: { maps: { normal: null } }
			},
			recipes: emptyRecipes,
			palette: [],
			entityKind: null,
			facts,
			materialLabel: 'Oak Veneer',
			curated: false
		});
		expect(fields.relief.disabled).toBe(true);
		expect(fields.relief.readout).toBe('map off');
		expect(mapEditorRefusal('normal-control-without-normal', 'fallback')).toBe('Relief needs its map');
		expect(mapEditorRefusal('mapping-requires-metric-basis', 'fallback')).toBe('This model has no metric basis; use a UV set');
		expect(mapEditorRefusal('invalid-value', 'fallback', 'Size must be 0.02–20 m.')).toBe('Size must be 0.02–20 m.');
		expect(mapEditorRefusal('no-change', 'fallback')).toBeNull();
	});

	it('merges draft edits with last-write-wins per field', () => {
		const merged = mergeDraftEdits(
			[
				{ field: 'roughness', op: 'set', value: 0.4 },
				{ field: 'metalness', op: 'set', value: 0.2 }
			],
			[{ field: 'roughness', op: 'set', value: 0.7 }]
		);
		expect(merged).toEqual([
			{ field: 'roughness', op: 'set', value: 0.7 },
			{ field: 'metalness', op: 'set', value: 0.2 }
		]);
	});

	describe('targeted UV repair (#453 finding 2)', () => {
		const authoredUv = { kind: 'uv', set: 1, repeat: [3, 2], rotation: 0.5, offset: [0.25, 0.1] } as const;

		it('corrects the role binding mapping it samples through and keeps its transforms', () => {
			const source = {
				base: { catalogue: 'wood-oak-veneer' },
				overrides: {
					mapping: { kind: 'uv', set: 0, repeat: [5, 5], rotation: 0, offset: [0, 0] },
					maps: { occlusion: { image: { textureId: 'ao' }, mapping: authoredUv } }
				}
			} as const;
			expect(repairRoleMappingEdits(source as never, emptyRecipes, 'occlusion', 'uv0')).toEqual({
				kind: 'edits',
				edits: [
					{
						field: 'maps.occlusion',
						op: 'set',
						value: { image: { textureId: 'ao' }, mapping: { ...authoredUv, set: 0 } }
					}
				]
			});
		});

		it('corrects the set mapping when the role follows it, preserving repeat, rotation and offset', () => {
			const source = {
				base: { catalogue: 'wood-oak-veneer' },
				overrides: { mapping: authoredUv }
			} as const;
			const repair = repairRoleMappingEdits(source as never, emptyRecipes, 'color', 'uv0');
			expect(repair).toEqual({
				kind: 'edits',
				edits: [
					{
						field: 'maps.color',
						op: 'set',
						value: { image: expect.anything(), mapping: { ...authoredUv, set: 0 } }
					}
				]
			});
		});

		it('keeps metric rotation and offset when surface mapping becomes UV set 0', () => {
			const source = {
				base: { catalogue: 'wood-oak-veneer' },
				overrides: {
					mapping: { kind: 'surface', metric: { tileMeters: [0.6, 0.4], rotation: 1, offset: [0.5, 0.2] } }
				}
			} as const;
			expect(repairRoleMappingEdits(source as never, emptyRecipes, null, 'uv0')).toEqual({
				kind: 'edits',
				edits: [
					{
						field: 'mapping',
						op: 'set',
						value: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 1, offset: [0.5, 0.2] }
					}
				]
			});
		});

		it('names the material when the offending mapping is its own binding mapping', () => {
			const recipe = {
				profile: MATERIAL_PROFILE,
				color: '#ffffff',
				roughness: 1,
				metalness: 0,
				occlusionStrength: 1,
				normalScale: 1,
				mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
				maps: { occlusion: { image: 'h'.repeat(64), mapping: authoredUv } }
			};
			const recipes = new Map([['m'.repeat(64), recipe]]);
			expect(
				repairRoleMappingEdits({ base: { material: 'm'.repeat(64) } } as never, recipes as never, 'occlusion', 'uv0', {
					images: { occlusion: { shipped: 'shipped-ao' } }
				})
			).toEqual({
				kind: 'edits',
				edits: [
					{
						field: 'maps.occlusion',
						op: 'set',
						value: expect.objectContaining({
							image: { shipped: 'shipped-ao' },
							mapping: { ...authoredUv, set: 0 },
							component: 'r',
							invert: false
						})
					}
				]
			});
		});

		it('turns a metric target mapping into identity UV0 only on a model', () => {
			const source = {
				base: { catalogue: 'wood-oak-veneer' },
				overrides: {
					mapping: { kind: 'target', metric: { tileMeters: [0.8, 0.8], rotation: 0, offset: [0, 0] } }
				}
			} as const;
			expect(repairRoleMappingEdits(source as never, emptyRecipes, 'color', 'uv0', { isModel: true })).toEqual({
				kind: 'edits',
				edits: [
					{
						field: 'maps.color',
						op: 'set',
						value: {
							image: expect.anything(),
							mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] }
						}
					}
				]
			});
		});

		it('refuses an incompatible metric→UV repair on a target without a model basis', () => {
			const source = {
				base: { catalogue: 'wood-oak-veneer' },
				overrides: {
					mapping: { kind: 'target', metric: { tileMeters: [0.8, 0.8], rotation: 0, offset: [0, 0] } }
				}
			} as const;
			expect(repairRoleMappingEdits(source as never, emptyRecipes, 'color', 'uv0')).toEqual({
				kind: 'refusal',
				message:
					'This map is sized in metres; switching it to a UV set would change its scale. Replace the image or use colour instead.'
			});
		});

		it('refuses a UV→surface unit change instead of silently rescaling', () => {
			const source = {
				base: { catalogue: 'wood-oak-veneer' },
				overrides: { mapping: authoredUv }
			} as const;
			expect(repairRoleMappingEdits(source as never, emptyRecipes, 'color', 'surface')).toEqual({
				kind: 'refusal',
				message:
					'This map uses a UV transform; switching it to surface mapping would change its scale. Use UV set 0 or replace the image.'
			});
		});

		it('uses the verified local image and keeps convention and channel conversion', () => {
			const recipe = {
				profile: MATERIAL_PROFILE,
				color: '#ffffff',
				roughness: 1,
				metalness: 0,
				occlusionStrength: 1,
				normalScale: 1,
				mapping: authoredUv,
				maps: { normal: { image: 'h'.repeat(64), convention: '-Y', mapping: authoredUv } }
			};
			const recipes = new Map([['m'.repeat(64), recipe]]);
			const repair = repairRoleMappingEdits({ base: { material: 'm'.repeat(64) } } as never, recipes as never, 'normal', 'uv0', {
				images: { normal: { shipped: 'project-normal' } }
			});
			expect(repair).toMatchObject({
				kind: 'edits',
				edits: [
					{
						field: 'maps.normal',
						op: 'set',
						value: {
							image: { shipped: 'project-normal' },
							convention: '-Y',
							mapping: { kind: 'uv', set: 0 }
						}
					}
				]
			});
		});
	});
});
