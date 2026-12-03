/**
 * Cloud identity, auth and ids — deliberately free of the project model.
 *
 * `/` and `/projects` need sign-in, a minted project id and the typed persistence
 * error, but not envelope validation or units. Keeping these here means those
 * routes never pull the project-model barrel (and Three) into their first load.
 * `project-persistence.ts` re-exports every name so existing callers are unchanged.
 */
export type ProjectLoginIntent = 'projects' | 'save';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ProjectSession =
	| { authenticated: false }
	| { authenticated: true; user: { id: string } };

export type ProjectAuth = {
	getSession(signal?: AbortSignal): Promise<ProjectSession>;
	signIn: (intent?: ProjectLoginIntent, returnTo?: string) => void | Promise<void>;
	signOut: (signal?: AbortSignal) => Promise<void>;
};

export type ProjectPersistenceErrorCode =
	| 'configuration'
	| 'auth'
	| 'invalid'
	| 'not-found'
	| 'too-large'
	| 'network'
	| 'server'
	| 'conflict'
	| 'collision'
	| 'project-busy'
	| 'unpublish-first';

export class ProjectPersistenceError extends Error {
	constructor(
		readonly code: ProjectPersistenceErrorCode,
		message: string,
		readonly status?: number,
		/** The server's typed refusal, when it supplied one. */
		readonly serverCode?: string,
		readonly issues?: readonly { path: string; code: string; message: string }[],
	) {
		super(message);
		this.name = 'ProjectPersistenceError';
	}
}

function normalizeApiOrigin(origin: string): string {
	return origin.trim().replace(/\/+$/, '');
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
	return signal?.aborted === true || (error instanceof DOMException && error.name === 'AbortError');
}

function errorCodeForStatus(status: number): ProjectPersistenceErrorCode {
	if (status === 401) return 'auth';
	if (status === 404) return 'not-found';
	if (status === 409) return 'conflict';
	if (status === 413) return 'too-large';
	if (status >= 500) return 'server';
	return 'invalid';
}

const AUTH_MESSAGES: Readonly<Record<string, string>> = {
	invalid_login: 'Username or password is incorrect.',
	invalid_credentials: 'Check the username and password requirements.',
	credentials_unavailable: 'Username or account is already registered.',
	rate_limited: 'Too many attempts. Try again later.',
	auth_busy: 'Authentication is busy. Try again shortly.',
	forbidden: 'The Cloud API refused this editor origin.',
	unauthorized: 'Your session needs sign-in.',
};

type AuthDiagnostic = Readonly<{
	stage: string;
	status?: number;
	code: string;
	requestId?: string;
}>;

export class ProjectAuthError extends ProjectPersistenceError {
	constructor(
		message: string,
		readonly diagnostic: AuthDiagnostic,
	) {
		super(
			diagnostic.status ? errorCodeForStatus(diagnostic.status) : 'network',
			message,
			diagnostic.status,
			diagnostic.code,
		);
	}
}

export function authDiagnosticText(error: unknown): string {
	if (!(error instanceof ProjectAuthError)) return '';
	const { stage, status, code, requestId } = error.diagnostic;
	return [stage, status === undefined ? null : `HTTP ${status}`, code, requestId]
		.filter(Boolean)
		.join(' · ');
}

const SAFE_SESSION_CODES = [
	'authenticated',
	'cookie_missing',
	'cookie_invalid_or_expired',
	'sessions_disabled',
];

function responseDiagnostic(stage: string, response: Response) {
	const requestId = response.headers.get('X-Auth-Request-Id');
	return {
		stage,
		status: response.status,
		...(requestId && /^[a-f0-9-]{36}$/.test(requestId) ? { requestId } : {}),
	};
}

function responseSessionCode(response: Response): string {
	const code = response.headers.get('X-Auth-Session');
	return code && SAFE_SESSION_CODES.includes(code) ? code : 'session_unconfirmed';
}

export function projectOpenAuthError(response: Response): ProjectAuthError {
	return new ProjectAuthError('Sign-in is required', {
		...responseDiagnostic('open project', response),
		code: responseSessionCode(response),
	});
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

async function authRequest(
	fetchImpl: FetchLike,
	origin: string,
	stage: 'login' | 'register' | 'credentials' | 'me' | 'logout',
	init: RequestInit,
	signal?: AbortSignal,
) {
	let response: Response;
	try {
		response = await fetchImpl(`${origin}/auth/${stage}`, {
			...init,
			credentials: 'include',
			cache: 'no-store',
			redirect: 'error',
			signal,
			headers: {
				Accept: 'application/json',
				...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
			},
		});
	} catch (error) {
		if (isAbort(error, signal)) throw error;
		throw new ProjectAuthError('The Cloud API could not be reached.', {
			stage,
			code: 'request_failed',
		});
	}
	const diagnostic = responseDiagnostic(stage, response);
	const body: unknown = await response.json().catch(() => null);
	const serverCode = record(record(body)?.error)?.code;
	if (!response.ok) {
		const known = typeof serverCode === 'string' && Object.hasOwn(AUTH_MESSAGES, serverCode);
		const code = known
			? serverCode
			: response.status >= 500
				? 'service_unavailable'
				: 'request_rejected';
		throw new ProjectAuthError(
			known
				? AUTH_MESSAGES[serverCode]
				: response.status >= 500
					? 'The Cloud API is unavailable.'
					: 'The Cloud API rejected the request.',
			{ ...diagnostic, code },
		);
	}
	return { body, diagnostic, sessionCode: responseSessionCode(response) };
}

function readSession(value: unknown): ProjectSession | null {
	const session = record(value);
	if (session?.authenticated === false) return { authenticated: false };
	const id = record(session?.user)?.id;
	return session?.authenticated === true && typeof id === 'string' && id.length > 0
		? { authenticated: true, user: { id } }
		: null;
}

/** Only a project address can continue an Open or carry the Stage posture through a Save. */
export function projectAuthReturnTo(value: string | null, projectId?: string): string | null {
	if (!value?.startsWith('/project/') || value.includes('\\')) return null;
	const url = new URL(value, 'https://editor.invalid');
	const match = /^\/project\/([^/]+)\/spatial$/.exec(url.pathname);
	if (!match || url.origin !== 'https://editor.invalid') return null;
	let id: string;
	try {
		id = decodeURIComponent(match[1]);
	} catch {
		return null;
	}
	if (id.includes('/') || id.includes('\\') || (projectId !== undefined && id !== projectId))
		return null;
	const query = new URLSearchParams();
	if (url.searchParams.get('entry') === 'studio') {
		query.set('entry', 'studio');
		const object = url.searchParams.get('object');
		if (object) query.set('object', object);
	}
	return url.pathname + (query.size ? `?${query}` : '');
}

export function projectLoginUrl(intent: ProjectLoginIntent, returnTo?: string): string {
	const query = new URLSearchParams({ intent });
	const destination = projectAuthReturnTo(returnTo ?? null);
	if (destination) query.set('returnTo', destination);
	return `/login?${query}`;
}

export function createProjectAuth(apiOrigin: string, fetchImpl?: FetchLike) {
	const origin = normalizeApiOrigin(apiOrigin);
	const requestFetch = fetchImpl ?? globalThis.fetch?.bind(globalThis);
	if (!origin || !requestFetch) {
		throw new ProjectPersistenceError('configuration', 'Cloud requests are unavailable');
	}
	const request = (
		stage: Parameters<typeof authRequest>[2],
		init: RequestInit,
		signal?: AbortSignal,
	) => authRequest(requestFetch, origin, stage, init, signal);

	async function checkSession(signal?: AbortSignal) {
		const result = await request('me', { method: 'GET' }, signal);
		const session = readSession(result.body);
		if (!session)
			throw new ProjectAuthError('The Cloud API returned an invalid session response.', {
				...result.diagnostic,
				code: 'invalid_response',
			});
		return { ...result, session };
	}

	return {
		getSession: (signal?: AbortSignal) => checkSession(signal).then(({ session }) => session),
		async getCredentialStatus(signal?: AbortSignal): Promise<boolean> {
			const result = await request('credentials', { method: 'GET' }, signal);
			const enrolled = record(result.body)?.enrolled;
			if (typeof enrolled !== 'boolean')
				throw new ProjectAuthError('Credential status is unavailable.', {
					...result.diagnostic,
					code: 'invalid_response',
				});
			return enrolled;
		},
		async submitCredentials(
			stage: 'login' | 'register' | 'credentials',
			username: string,
			password: string,
		): Promise<void> {
			const result = await request(stage, {
				method: 'POST',
				body: JSON.stringify({ username, password }),
			});
			const issued = readSession(result.body);
			if (!issued?.authenticated)
				throw new ProjectAuthError('The Cloud API did not issue a session.', {
					...result.diagnostic,
					code: 'invalid_response',
				});
			const checked = await checkSession();
			if (!checked.session.authenticated || checked.session.user.id !== issued.user.id) {
				throw new ProjectAuthError(
					'The browser could not verify the new session. Your work is still available in this tab.',
					{
						...checked.diagnostic,
						code: checked.session.authenticated ? 'identity_mismatch' : checked.sessionCode,
					},
				);
			}
		},
		signIn: (intent: ProjectLoginIntent = 'projects', returnTo?: string) => {
			if (typeof window === 'undefined')
				throw new ProjectPersistenceError('configuration', 'Sign-in is unavailable');
			window.location.assign(projectLoginUrl(intent, returnTo));
		},
		async signOut(signal?: AbortSignal) {
			await request('logout', { method: 'POST' }, signal);
			const checked = await checkSession(signal);
			if (checked.session.authenticated)
				throw new ProjectAuthError('Sign-out could not be verified.', {
					...checked.diagnostic,
					code: 'session_still_active',
				});
		},
	} satisfies ProjectAuth & {
		getCredentialStatus(signal?: AbortSignal): Promise<boolean>;
		submitCredentials(
			stage: 'login' | 'register' | 'credentials',
			username: string,
			password: string,
		): Promise<void>;
	};
}

export function createProjectId(
	randomUUID: () => string = () => globalThis.crypto.randomUUID(),
): string {
	return `project:${randomUUID()}`;
}
