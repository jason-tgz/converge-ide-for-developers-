/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Copyright 2025-2026 Benjamin Simkin. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { isLinux, isMacintosh, isWindows } from '../../../../../base/common/platform.js';

export const os = isWindows ? 'windows' : isMacintosh ? 'mac' : isLinux ? 'linux' : null

const _tryNode = <T>(fn: () => T, fallback: T): T => {
	try { if (typeof process !== 'undefined') return fn() } catch { /* browser context */ }
	return fallback
}

export const homeDir = _tryNode(() => require('os').homedir() as string, null)
export const username = _tryNode(() => require('os').userInfo().username as string, null)
export const shellPath = _tryNode(() => (process.env.SHELL || process.env.COMSPEC || null) as string | null, null)
export const arch = _tryNode(() => process.arch as string, null)
export const hostname = _tryNode(() => require('os').hostname() as string, null)
export const tmpDir = _tryNode(() => require('os').tmpdir() as string, null)

