/**
 * T2 P7 — a group's linked Glow travels as a member index.
 *
 * A template crosses projects, so it cannot name a captured entity id. The
 * referent is the emitter's index in the template's own member order; placement
 * maps it onto the Point id that copy allocates. These witnesses pin the codec
 * (range, distinctness, Point kind, receiver kind, no raw `fixtureGlow`) and the
 * allocation map itself.
 */
import { describe, expect, it } from 'vitest';
import {
	canonicalGroupTemplateJson,
	fixtureGlowForMember,
	readGroupTemplate,
	type GroupTemplateMember,
} from '../src/scene-planning/group-template';

function receiver(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		kind: 'model',
		name: 'Opal globe',
		assetId: 'fixture-hanging-industrial',
		fallback: 'generic',
		position: [0, 1, 0],
		rotation: [0, 0, 0],
		scale: 1,
		...overrides,
	};
}

function point(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		kind: 'light',
		light: 'point',
		name: 'Emitter',
		color: '#ffd9a0',
		intensity: 12,
		castShadow: false,
		position: [0, 1.2, 0],
		rotation: [0, 0, 0],
		...overrides,
	};
}

function spot(): Record<string, unknown> {
	return point({ light: 'spot', angle: 0.5, name: 'Downlight' });
}

function template(members: readonly Record<string, unknown>[]): Record<string, unknown> {
	// The template body carries no version or kind; the Library wrapper owns those.
	return { name: 'Hanging fixture', members };
}

describe('group template — linked Glow member index', () => {
	it('round-trips a model member that names a distinct Point member', () => {
		const parsed = readGroupTemplate(template([receiver({ fixtureGlowEmitterMemberIndex: 1 }), point()]));
		expect(parsed.success).toBe(true);
		if (!parsed.success) return;
		const member = parsed.template.members[0]!;
		expect(member.kind === 'model' ? member.fixtureGlowEmitterMemberIndex : undefined).toBe(1);
		const reread = readGroupTemplate(JSON.parse(parsed.canonicalJson));
		expect(reread.success).toBe(true);
		if (reread.success) expect(reread.canonicalJson).toBe(parsed.canonicalJson);
		expect(canonicalGroupTemplateJson(parsed.template)).toBe(parsed.canonicalJson);
	});

	it('refuses an index outside the member list', () => {
		const parsed = readGroupTemplate(template([receiver({ fixtureGlowEmitterMemberIndex: 2 }), point()]));
		expect(parsed.success).toBe(false);
		if (parsed.success) return;
		expect(parsed.issues.map((issue) => issue.code)).toContain('invalid_fixture_glow_index');
	});

	it('refuses an index that names the receiver itself', () => {
		const parsed = readGroupTemplate(template([receiver({ fixtureGlowEmitterMemberIndex: 0 }), point()]));
		expect(parsed.success).toBe(false);
		if (parsed.success) return;
		expect(parsed.issues.map((issue) => issue.code)).toContain('invalid_fixture_glow_index');
	});

	it('refuses a receiver that is not an admitted pinned fixture', () => {
		const parsed = readGroupTemplate(
			template([
				receiver({
					assetId: 'paris-salon-chair',
					fixtureGlowEmitterMemberIndex: 1,
				}),
				point(),
			]),
		);
		expect(parsed.success).toBe(false);
		if (parsed.success) return;
		expect(parsed.issues.map((issue) => issue.code)).toContain(
			'fixture_glow_receiver_unqualified',
		);
	});

	it('refuses an index that names a Spot', () => {
		const parsed = readGroupTemplate(template([receiver({ fixtureGlowEmitterMemberIndex: 1 }), spot()]));
		expect(parsed.success).toBe(false);
		if (parsed.success) return;
		expect(parsed.issues.map((issue) => issue.code)).toContain('fixture_glow_not_point');
	});

	it('refuses a raw captured link: a template never carries an entity id', () => {
		const parsed = readGroupTemplate(
			template([receiver({ fixtureGlow: { emitterId: 'point-a' } }), point()]),
		);
		expect(parsed.success).toBe(false);
		if (parsed.success) return;
		expect(parsed.issues.map((issue) => issue.code)).toContain('unknown-key');
	});

	it('refuses an index on a light member', () => {
		const parsed = readGroupTemplate(
			template([receiver(), point({ fixtureGlowEmitterMemberIndex: 0 })]),
		);
		expect(parsed.success).toBe(false);
		if (parsed.success) return;
		expect(parsed.issues.map((issue) => issue.code)).toContain('invalid_fixture_glow_index');
	});
});

describe('group placement — index to allocated id', () => {
	const member = receiver({ fixtureGlowEmitterMemberIndex: 1 }) as unknown as GroupTemplateMember;

	it('maps the index onto the id that copy allocated at that position', () => {
		expect(fixtureGlowForMember(member, ['copy-model', 'copy-point'])).toEqual({
			emitterId: 'copy-point',
		});
	});

	it('gives two independent copies their own emitters', () => {
		const first = fixtureGlowForMember(member, ['copy-a-model', 'copy-a-point']);
		const second = fixtureGlowForMember(member, ['copy-b-model', 'copy-b-point']);
		expect(first).not.toEqual(second);
		expect(first).toEqual({ emitterId: 'copy-a-point' });
		expect(second).toEqual({ emitterId: 'copy-b-point' });
	});

	it('returns no link for an unlinked member', () => {
		expect(fixtureGlowForMember(receiver() as unknown as GroupTemplateMember, ['a', 'b'])).toBeUndefined();
	});
});
