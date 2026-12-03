import { env } from '$env/dynamic/public';

/** Vercel ships a first-party API rewrite on every editor hostname. */
export function projectApiOrigin(): string | undefined {
	return import.meta.env.MODE === 'vercel' ? '/api' : env.PUBLIC_API_ORIGIN;
}
