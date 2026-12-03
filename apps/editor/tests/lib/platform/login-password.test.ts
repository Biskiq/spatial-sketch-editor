// @vitest-environment jsdom
import { goto } from '$app/navigation';
import { expect, it, vi } from 'vitest';
import Login from '../../../src/routes/login/+page.svelte';
import { eventually, mountWithProps, settle } from '../../kit/dom';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

it.each([7, 8])('enforces the eight-character minimum before sending a %s-character password', async (length) => {
	const initialSession = Promise.withResolvers<Response>();
	const verifiedSession = Promise.withResolvers<Response>();
	const signedIn = { authenticated: true, user: { id: 'local:test' } };
	const request = vi.spyOn(globalThis, 'fetch')
		.mockImplementationOnce(() => initialSession.promise)
		.mockResolvedValueOnce(Response.json(signedIn))
		.mockImplementationOnce(() => verifiedSession.promise);
	vi.mocked(goto).mockReset();
	const { target, unmount } = mountWithProps(Login, {});
	try {
		expect(target.textContent).toContain('Checking session…');
		expect(target.querySelector('form')).toBeNull();

		initialSession.resolve(Response.json({ authenticated: false }));
		await eventually(() => target.querySelector('form') !== null);
		const username = target.querySelector<HTMLInputElement>('#username')!;
		const password = target.querySelector<HTMLInputElement>('#password')!;
		expect(password.minLength).toBe(8);
		expect(password.maxLength).toBe(128);
		username.value = 'test.creator';
		username.dispatchEvent(new Event('input', { bubbles: true }));
		password.value = 'x'.repeat(length);
		password.dispatchEvent(new Event('input', { bubbles: true }));
		await settle();
		target.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await settle();

		const posts = request.mock.calls.filter(([, init]) => init?.method === 'POST');
		if (length === 8) {
			expect(posts).toHaveLength(1);
			expect(JSON.parse(posts[0]![1]!.body as string)).toEqual({ username: 'test.creator', password: 'xxxxxxxx' });
			await eventually(() => request.mock.calls.length === 3);
			expect(request).toHaveBeenNthCalledWith(3, expect.stringMatching(/\/auth\/me$/), expect.objectContaining({
				method: 'GET', credentials: 'include', cache: 'no-store',
			}));
			expect(goto).not.toHaveBeenCalled();
			verifiedSession.resolve(Response.json(signedIn));
			await eventually(() => vi.mocked(goto).mock.calls.length === 1);
			expect(goto).toHaveBeenCalledWith('/projects', { replaceState: true });
		} else {
			expect(posts).toHaveLength(0);
			expect(request).toHaveBeenCalledTimes(1);
			expect(goto).not.toHaveBeenCalled();
			expect(target.querySelector('[role="alert"]')?.textContent).toContain('between 8 and 128');
		}
	} finally {
		unmount();
		request.mockRestore();
	}
});
