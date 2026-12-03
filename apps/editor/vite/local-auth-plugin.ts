import { randomUUID } from 'node:crypto';
import type { Plugin } from 'vite';

/** The local supervisor is the only caller. Vite never bundles this into the editor. */
export function localAuthPlugin(): Plugin {
	const run = randomUUID();
	return {
		name: 'biskiq-local-auth',
		apply: 'serve',
		configureServer(server) {
			const scope = process.env.BISKIQ_LOCAL_SESSION_SCOPE;
			const mode = process.env.BISKIQ_LOCAL_AUTH_MODE;
			const editor = process.env.EDITOR_ORIGIN;
			const api = process.env.API_ORIGIN;
			const secret = process.env.E2E_TEST_AUTH_SECRET;
			if (
				process.env.NODE_ENV !== 'development' ||
				!scope || !/^[a-z0-9-]{1,32}$/.test(scope) ||
				!editor || !/^http:\/\/localhost:\d+$/.test(editor) ||
				!api || !/^http:\/\/localhost:\d+$/.test(api) ||
				(mode !== 'auto' && mode !== 'manual' && mode !== 'guest') ||
				(mode === 'auto' && !secret)
			) return;
			const marker = `biskiq-local-auth-${scope}`;
			const editorHost = new URL(editor).host;

			server.middlewares.use(async (req, res, next) => {
				const path = req.url?.split('?', 1)[0];
				const cookies = req.headers.cookie ?? '';
				const site = req.headers['sec-fetch-site'];
				if (
					req.method !== 'GET' || req.headers.host !== editorHost ||
					req.headers['sec-fetch-mode'] !== 'navigate' ||
					(site !== 'none' && site !== 'same-origin') ||
					!(path === '/' || path === '/login' || path === '/projects' || path === '/studio' ||
						/^\/project\/[^/]+\/spatial\/?$/.test(path ?? '')) ||
					cookies.split(/;\s*/).includes(`${marker}=${run}`)
				) return next();

				try {
					const signal = AbortSignal.timeout(5_000);
					const checked = await fetch(`${api}/auth/me`, { headers: { cookie: cookies }, signal });
					if (!checked.ok) throw new Error(`session check HTTP ${checked.status}`);
					const session = await checked.json();
					const developer = session.authenticated && session.user?.id === 'google:e2e-local-developer';
					let response: Response | undefined;
					if (mode === 'auto' && !developer) {
						response = await fetch(`${api}/test-auth/session`, {
							method: 'POST',
							headers: { origin: editor, authorization: `Bearer ${secret}`, 'content-type': 'application/json', cookie: cookies },
							body: JSON.stringify({ user: 'local-developer' }),
							signal,
						});
					} else if (session.authenticated && (mode === 'guest' || (mode === 'manual' && developer))) {
						response = await fetch(`${api}/auth/logout`, {
							method: 'POST',
							headers: { origin: editor, cookie: cookies },
							signal,
						});
					}
					if (response && (!response.ok || response.headers.getSetCookie().length === 0)) {
						throw new Error(`session update HTTP ${response.status}`);
					}
					res.setHeader('Cache-Control', 'private, no-store');
					res.setHeader('Set-Cookie', [
						...(response?.headers.getSetCookie() ?? []),
						`${marker}=${run}; Path=/; HttpOnly; SameSite=Lax`,
					]);
				} catch {
					server.config.logger.warn('[local auth] Browser setup failed. Check API readiness and reload.');
				}
				next();
			});
		},
	};
}
