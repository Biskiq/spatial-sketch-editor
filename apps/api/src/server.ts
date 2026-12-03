import type { FastifyInstance } from 'fastify';

import { createApp } from './app.js';
import { ConfigError, readConfig, type ApiConfig } from './config.js';
import { createPool, type DatabasePool } from './database.js';
import { createR2ObjectStore, type ObjectStore } from './object-store.js';
import { installShutdownHandlers, type ShutdownProcess } from './shutdown.js';

/** The development-only local store implies a loopback-only listener. */
export function listenHostFor(config: Pick<ApiConfig, 'objectStoreMode'>): string {
	return config.objectStoreMode === 'local' ? '127.0.0.1' : '0.0.0.0';
}

export type StartServerOptions = {
	config?: ApiConfig;
	env?: NodeJS.ProcessEnv;
	pool?: DatabasePool;
	objectStore?: ObjectStore;
	processLike?: ShutdownProcess;
};

export async function startServer(options: StartServerOptions = {}): Promise<FastifyInstance> {
	const config = options.config ?? readConfig(options.env);
	const app = createApp({
		pool: options.pool ?? createPool(config),
		apiOrigin: config.apiOrigin,
		editorOrigin: config.editorOrigin,
		editorOriginAliases: config.editorOriginAliases,
		localSessionScope: config.localSessionScope,
		sessionKey: config.sessionKey,
		trustProxy: config.trustProxy,
		objectStore: options.objectStore ?? createR2ObjectStore(config),
		objectNamespace: config.r2ObjectNamespace,
		...(config.testAuthSecret ? { testAuth: { secret: config.testAuthSecret } } : {}),
	});
	const closeOnce = installShutdownHandlers(app, options.processLike);

	try {
		await app.listen({ host: listenHostFor(config), port: config.port });
	} catch (error) {
		await closeOnce();
		throw error;
	}

	return app;
}

export async function main(): Promise<void> {
	try {
		await startServer();
	} catch (error) {
		console.error(
			error instanceof ConfigError ? `[api] ${error.message}` : '[api] failed to start',
		);
		process.exitCode = 1;
	}
}
