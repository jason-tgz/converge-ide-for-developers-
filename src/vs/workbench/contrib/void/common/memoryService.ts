/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Copyright 2025-2026 Benjamin Simkin. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IVoidSettingsService } from './voidSettingsService.js';

export interface IMemoryService {
	readonly _serviceBrand: undefined;
	resolveMemoryContext(messages: string[]): string;
}

export const IMemoryService = createDecorator<IMemoryService>('MemoryService');

class MemoryService implements IMemoryService {
	readonly _serviceBrand: undefined;

	constructor(
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
	) { }

	private _tokenize(text: string): Set<string> {
		const tokens = text
			.toLowerCase()
			.split(/[^a-z0-9_]+/g)
			.map(t => t.trim())
			.filter(t => t.length >= 3);
		return new Set(tokens);
	}

	resolveMemoryContext(messages: string[]): string {
		const { enableMemory, projectMemory, userMemory, memoryMaxItems } = this.voidSettingsService.state.globalSettings;
		if (!enableMemory) return '';

		const allMemoryItems = [
			...projectMemory.split('\n').map(line => ({ line: line.trim(), source: 'project' as const })),
			...userMemory.split('\n').map(line => ({ line: line.trim(), source: 'user' as const })),
		].filter(item => !!item.line);

		if (!allMemoryItems.length) return '';

		const queryTokens = this._tokenize(messages.join('\n'));
		const score = (line: string) => {
			const tokens = this._tokenize(line);
			let matches = 0;
			for (const token of tokens) {
				if (queryTokens.has(token)) matches += 1;
			}
			return matches;
		};

		const ranked = allMemoryItems
			.map(item => ({ ...item, score: score(item.line) }))
			.sort((a, b) => b.score - a.score || (a.source === 'project' ? -1 : 1) || a.line.localeCompare(b.line))
			.slice(0, Math.max(1, memoryMaxItems));

		const rendered = ranked.map(item => `- [${item.source}] ${item.line}`).join('\n');
		return rendered ? `MEMORY CONTEXT:\n${rendered}` : '';
	}
}

registerSingleton(IMemoryService, MemoryService, InstantiationType.Delayed);

