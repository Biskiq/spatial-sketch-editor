import { describe, expect, it, vi } from 'vitest';

import { createProjectAuth } from '$lib/platform/project-persistence';
import { authDiagnosticText, projectAuthReturnTo } from '$lib/platform/project-identity';

describe('project authentication transport', () => {
	it('redirects sign-in to the local form while preserving the requested intent', () => {
		const assign = vi.fn();
		vi.stubGlobal('window', { location: { assign } });
		try {
			createProjectAuth('https://api.example').signIn('save');
			expect(assign).toHaveBeenCalledWith('/login?intent=save');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('reads the app-owned session without changing its identity shape', async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const auth = createProjectAuth('https://api.example', async (url, init) => {
			calls.push({ url, init: init ?? {} });
			return new Response(JSON.stringify({ authenticated: true, user: { id: 'google:legacy-owner' } }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		});

		await expect(auth.getSession()).resolves.toEqual({ authenticated: true, user: { id: 'google:legacy-owner' } });
		expect(calls[0]?.url).toBe('https://api.example/auth/me');
		expect(calls[0]?.init.credentials).toBe('include');
	});
});

const signedIn = { authenticated: true, user: { id: 'local:account-a' } };
const requestId = '12a831c2-183d-4f01-b4c8-1ac1e410047e';

describe('browser authentication continuity', () => {
	it('requires the same session identity on a separate credentialed request', async () => {
		const fetch = vi.fn()
			.mockResolvedValueOnce(Response.json(signedIn))
			.mockResolvedValueOnce(Response.json({ authenticated: false }, {
				headers: { 'X-Auth-Session': 'cookie_missing', 'X-Auth-Request-Id': requestId },
			}))
			.mockResolvedValueOnce(Response.json(signedIn))
			.mockResolvedValueOnce(Response.json({ authenticated: true, user: { id: 'local:account-b' } }))
			.mockResolvedValueOnce(Response.json(signedIn))
			.mockResolvedValueOnce(Response.json(signedIn));
		const auth = createProjectAuth('/api', fetch);

		const lostCookie = await auth.submitCredentials('login', 'fixture', 'fixture-password').catch((error) => error);
		expect(authDiagnosticText(lostCookie)).toBe(`me · HTTP 200 · cookie_missing · ${requestId}`);
		await expect(auth.submitCredentials('login', 'fixture', 'fixture-password')).rejects.toMatchObject({ serverCode: 'identity_mismatch' });
		await expect(auth.submitCredentials('login', 'fixture', 'fixture-password')).resolves.toBeUndefined();
		expect(fetch).toHaveBeenNthCalledWith(2, '/api/auth/me', expect.objectContaining({
			method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error',
		}));
	});

	it('shows a safe error and request reference for an authentication rejection', async () => {
		const auth = createProjectAuth('/api', async () => Response.json(
			{ error: { code: 'invalid_login', message: 'sensitive upstream detail' } },
			{ status: 401, headers: { 'X-Auth-Request-Id': requestId } },
		));
		const error = await auth.submitCredentials('login', 'fixture', 'fixture-password').catch((failure) => failure);
		expect(error.message).toBe('Username or password is incorrect.');
		expect(authDiagnosticText(error)).toBe(`login · HTTP 401 · invalid_login · ${requestId}`);
	});

	it('retains the project and Studio posture without replaying create or copy effects', () => {
		const path = '/project/project%3Afirst/spatial?create=1&entry=studio&object=form-1&copy=ignored';
		expect(projectAuthReturnTo(path, 'project:first')).toBe('/project/project%3Afirst/spatial?entry=studio&object=form-1');
		expect(projectAuthReturnTo(path, 'project:second')).toBeNull();
		expect(projectAuthReturnTo('//outside.example/project/1/spatial')).toBeNull();
		expect(projectAuthReturnTo('/project/%2Foutside.example/spatial')).toBeNull();
	});
});
