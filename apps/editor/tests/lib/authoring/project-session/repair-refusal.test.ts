/** T2 P1 — typed relink refusals never expose a raw server message. */
import { describe, expect, it } from 'vitest';
import { ProjectPersistenceError } from '$lib/platform/project-persistence';
import { repairRefusalFor } from '$lib/authoring/project-session/repair-refusal';

describe('repair refusal copy', () => {
	it('names the exact-byte mismatch and the working alternative', () => {
		expect(
			repairRefusalFor(new ProjectPersistenceError('invalid', 'raw parser detail', 422, 'image_mismatch'))
		).toBe('That file does not match the saved image. Choose the original file or replace the image.');
	});

	it('explains a changed pin without leaking the server payload', () => {
		const message = repairRefusalFor(
			new ProjectPersistenceError('conflict', 'pin sha256-abc expected', 409, 'image_pin_changed')
		);
		expect(message).toBe(
			'The saved version pins different image bytes. Replace the image instead of relinking.'
		);
		expect(message).not.toContain('sha256');
	});

	it('maps readiness, auth, missing project and storage failures', () => {
		expect(
			repairRefusalFor(new ProjectPersistenceError('project-busy', 'raw'))
		).toBe('The saved version changed or is still saving. Reload or wait, then try again.');
		expect(repairRefusalFor(new ProjectPersistenceError('auth', 'raw'))).toBe(
			'Sign in again to relink saved images.'
		);
		expect(repairRefusalFor(new ProjectPersistenceError('not-found', 'raw'))).toBe(
			'This image is no longer part of the saved project.'
		);
		expect(repairRefusalFor(new ProjectPersistenceError('network', 'raw'))).toBe(
			'Image storage is unavailable. Retry the repair or replace the image.'
		);
	});

	it('falls back to a safe message for an unknown failure', () => {
		expect(repairRefusalFor(new Error('ECONNRESET at /internal/key'))).toBe(
			'That file could not restore the saved image. Retry the repair or replace the image.'
		);
	});
});