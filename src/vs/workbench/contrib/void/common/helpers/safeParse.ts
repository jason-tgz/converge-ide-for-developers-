/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Copyright 2025-2026 Benjamin Simkin. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

export const safeParseJson = <T>(raw: string, fallback: T): T => {
	try {
		return JSON.parse(raw) as T
	} catch {
		return fallback
	}
}

