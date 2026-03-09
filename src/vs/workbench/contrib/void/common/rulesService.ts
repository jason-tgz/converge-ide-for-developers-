/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Copyright 2025-2026 Benjamin Simkin. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EndOfLinePreference } from '../../../../editor/common/model.js';
import { IVoidModelService } from './voidModelService.js';
import { IVoidSettingsService } from './voidSettingsService.js';

export interface IRulesService {
	readonly _serviceBrand: undefined;
	resolveRulesText(): string;
}

export const IRulesService = createDecorator<IRulesService>('RulesService');

class RulesService implements IRulesService {
	readonly _serviceBrand: undefined;

	constructor(
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IVoidModelService private readonly voidModelService: IVoidModelService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
	) { }

	private _readRuleFile(folderURI: URI, filename: '.convergerules' | '.voidrules'): string {
		try {
			const uri = URI.joinPath(folderURI, filename);
			const { model } = this.voidModelService.getModel(uri);
			if (!model) return '';
			return model.getValue(EndOfLinePreference.LF).trim();
		} catch {
			return '';
		}
	}

	resolveRulesText(): string {
		const { userRules, teamRules, enableProjectRules, aiInstructions } = this.voidSettingsService.state.globalSettings;
		const projectRules: string[] = [];
		if (enableProjectRules) {
			for (const folder of this.workspaceContextService.getWorkspace().folders) {
				const convergeRules = this._readRuleFile(folder.uri, '.convergerules');
				const legacyVoidRules = this._readRuleFile(folder.uri, '.voidrules');
				if (convergeRules) projectRules.push(convergeRules);
				else if (legacyVoidRules) projectRules.push(legacyVoidRules);
			}
		}

		const sections: string[] = [];
		if (teamRules.trim()) sections.push(`TEAM RULES:\n${teamRules.trim()}`);
		if (projectRules.length) sections.push(`PROJECT RULES:\n${projectRules.join('\n\n')}`);
		if (userRules.trim()) sections.push(`USER RULES:\n${userRules.trim()}`);
		if (aiInstructions.trim()) sections.push(`LEGACY AI INSTRUCTIONS:\n${aiInstructions.trim()}`);
		return sections.join('\n\n');
	}
}

registerSingleton(IRulesService, RulesService, InstantiationType.Delayed);

