/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Copyright 2025-2026 Benjamin Simkin. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IVoidSettingsService } from '../common/voidSettingsService.js';

type SSHSession = {
	sessionId: string;
	host: string;
	username: string | null;
	port: number | null;
}

export interface IRemoteExecutionService {
	readonly _serviceBrand: undefined;
	openSession(opts: { host: string; username: string | null; port: number | null }): SSHSession;
	closeSession(sessionId: string): void;
	getSession(sessionId: string): SSHSession | undefined;
	ensureRemoteAllowed(session: SSHSession): void;
	sshTarget(session: SSHSession): string;
}

export const IRemoteExecutionService = createDecorator<IRemoteExecutionService>('RemoteExecutionService');

class RemoteExecutionService implements IRemoteExecutionService {
	readonly _serviceBrand: undefined;
	private readonly sessions = new Map<string, SSHSession>();

	constructor(
		@IVoidSettingsService private readonly settingsService: IVoidSettingsService,
	) { }

	openSession(opts: { host: string; username: string | null; port: number | null }): SSHSession {
		const sessionId = generateUuid();
		const session: SSHSession = { sessionId, ...opts };
		this.sessions.set(sessionId, session);
		return session;
	}

	closeSession(sessionId: string): void {
		this.sessions.delete(sessionId);
	}

	getSession(sessionId: string): SSHSession | undefined {
		return this.sessions.get(sessionId);
	}

	sshTarget(session: SSHSession): string {
		return session.username ? `${session.username}@${session.host}` : session.host;
	}

	ensureRemoteAllowed(session: SSHSession): void {
		const { executionSafetyMode, enableRemoteExecution, remoteSshHosts } = this.settingsService.state.globalSettings;
		if (!enableRemoteExecution) {
			throw new Error('Remote execution is disabled. Enable it in convergeIDE Settings first.');
		}
		if (executionSafetyMode === 'yolo') return;

		const allowlist = new Set(
			remoteSshHosts
				.split('\n')
				.map(h => h.trim())
				.filter(Boolean)
		);
		if (!allowlist.has(session.host)) {
			throw new Error(`Host "${session.host}" is not in the SSH allowlist for safe mode.`);
		}
	}
}

registerSingleton(IRemoteExecutionService, RemoteExecutionService, InstantiationType.Delayed);

