import { CancellationToken } from '../../../../base/common/cancellation.js'
import { URI } from '../../../../base/common/uri.js'
import { IFileService } from '../../../../platform/files/common/files.js'
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js'
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js'
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js'
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js'
import { ISearchService } from '../../../services/search/common/search.js'
import { IEditCodeService } from './editCodeServiceInterface.js'
import { ITerminalToolService } from './terminalToolService.js'
import { LintErrorItem, BuiltinToolCallParams, BuiltinToolResultType, BuiltinToolName, AskQuestionItem } from '../common/toolsServiceTypes.js'
import { IVoidModelService } from '../common/voidModelService.js'
import { EndOfLinePreference } from '../../../../editor/common/model.js'
import { IVoidCommandBarService } from './voidCommandBarService.js'
import { computeDirectoryTree1Deep, IDirectoryStrService, stringifyDirectoryTree1Deep } from '../common/directoryStrService.js'
import { IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js'
import { timeout } from '../../../../base/common/async.js'
import { RawToolParamsObj } from '../common/sendLLMMessageTypes.js'
import { MAX_CHILDREN_URIs_PAGE, MAX_FILE_CHARS_PAGE, MAX_TERMINAL_BG_COMMAND_TIME, MAX_TERMINAL_INACTIVE_TIME } from '../common/prompt/prompts.js'
import { IVoidSettingsService } from '../common/voidSettingsService.js'
import { generateUuid } from '../../../../base/common/uuid.js'
import { IRemoteExecutionService } from './remoteExecutionService.js'


// tool use for AI
type ValidateBuiltinParams = { [T in BuiltinToolName]: (p: RawToolParamsObj) => BuiltinToolCallParams[T] }
type CallBuiltinTool = { [T in BuiltinToolName]: (p: BuiltinToolCallParams[T]) => Promise<{ result: BuiltinToolResultType[T] | Promise<BuiltinToolResultType[T]>, interruptTool?: () => void }> }
type BuiltinToolResultToString = { [T in BuiltinToolName]: (p: BuiltinToolCallParams[T], result: Awaited<BuiltinToolResultType[T]>) => string }


const isFalsy = (u: unknown) => {
	return !u || u === 'null' || u === 'undefined'
}

const validateStr = (argName: string, value: unknown) => {
	if (value === null) throw new Error(`Invalid LLM output: ${argName} was null.`)
	if (typeof value !== 'string') throw new Error(`Invalid LLM output format: ${argName} must be a string, but its type is "${typeof value}". Full value: ${JSON.stringify(value)}.`)
	return value
}

const PLACEHOLDER_PATTERNS = [
	/\b(your-username|<username>|\/your-username)\b/i,
	/\/(Users|home)\/your-username\b/i,
	/\b(your-server|your-domain|your-host|your-ip)\b/i,
	/\b(YOUR_PASSWORD|YOUR_API_KEY|YOUR_TOKEN|YOUR_SECRET)\b/i,
	/\bexample\.(com|org|net)\b/i,
	/\b\d{1,3}\.x{1,3}\.\d{1,3}\.x{1,3}\b/i,
	/\bxxx\.xxx\.xxx\.xxx\b/i,
]

const DANGEROUS_COMMAND_PATTERNS = [
	{ pattern: /\brm\s+(-rf?|--recursive)\s+\/\s*$/i, msg: 'Destructive command: rm -rf / will wipe the entire filesystem. Use a specific subdirectory.' },
	{ pattern: /\brm\s+(-rf?|--recursive)\s+\/\*\s*$/i, msg: 'Destructive command: rm -rf /* will wipe the entire filesystem.' },
	{ pattern: /\bdd\s+if=.*\bof=\/dev\/(sd|nvme|vd|hd)[a-z]\b/i, msg: 'Destructive command: dd to a block device will overwrite the disk.' },
	{ pattern: /\bmkfs\b/i, msg: 'Destructive command: mkfs will format a disk. This requires explicit user confirmation.' },
]

const validateCommandString = (value: unknown) => {
	const command = validateStr('command', value).trim()
	if (!command) throw new Error('Invalid LLM output format: command cannot be empty.')
	if (command.length > 4000) throw new Error('Invalid LLM output format: command is too long.')
	if (command.includes('\0')) throw new Error('Invalid LLM output format: command contains invalid null byte.')
	for (const pat of PLACEHOLDER_PATTERNS) {
		if (pat.test(command)) {
			throw new Error(`Invalid command contains placeholder text (matched: ${pat}). Discover the real environment first with: whoami; echo $HOME; pwd; ls; cat /etc/os-release.`)
		}
	}
	for (const { pattern, msg } of DANGEROUS_COMMAND_PATTERNS) {
		if (pattern.test(command)) {
			throw new Error(msg)
		}
	}
	return command
}

const shellEscapeSingle = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

const NON_INTERACTIVE_ENV_PREFIX = 'env CI=1 NONINTERACTIVE=1 GIT_TERMINAL_PROMPT=0 DEBIAN_FRONTEND=noninteractive HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1 PIP_DISABLE_PIP_VERSION_CHECK=1'

const ensureSshFlags = (segment: string) => {
	if (!/^\s*ssh\b/.test(segment)) return segment
	if (/\bBatchMode=/.test(segment)) return segment
	return segment.replace(/^\s*ssh\b/, 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10')
}

const ensureScpFlags = (segment: string) => {
	if (!/^\s*scp\b/.test(segment)) return segment
	if (/\s-B(\s|$)/.test(segment)) return segment
	return segment.replace(/^\s*scp\b/, 'scp -B -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10')
}

const normalizeSegmentForNonInteractive = (segment: string) => {
	let normalized = segment.trim()
	if (!normalized) return normalized

	// Block fully interactive commands with no non-interactive equivalent
	if (/^(vim|nvim|nano|less|more|man|top|htop|watch|tmux|screen)\b/i.test(normalized)) {
		throw new Error(`Interactive command "${normalized.split(/\s+/)[0]}" is not allowed here. Use a non-interactive alternative.`)
	}
	if (/^\s*sftp\b/i.test(normalized) && !/\s-b\s+/i.test(normalized)) {
		throw new Error('sftp must run in batch mode. Use "sftp -b <batch_file>" for non-interactive execution.')
	}
	if (/\bmysql_secure_installation\b/i.test(normalized)) {
		throw new Error('mysql_secure_installation is fully interactive. Use SQL commands instead: mysql -e "ALTER USER \'root\'@\'localhost\' IDENTIFIED BY \'password\';"')
	}
	if (/^\s*passwd\b/i.test(normalized) && !/\s--stdin\b/i.test(normalized)) {
		throw new Error('passwd is interactive. Use non-interactive alternative: echo "user:password" | chpasswd')
	}
	if (/^\s*crontab\s+-e\b/i.test(normalized)) {
		throw new Error('crontab -e opens an editor. Use "crontab <file>" or pipe from stdin: echo "* * * * * cmd" | crontab -')
	}
	if (/^\s*ssh-copy-id\b/i.test(normalized)) {
		throw new Error('ssh-copy-id is interactive. Use: cat ~/.ssh/key.pub | ssh user@host "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"')
	}

	normalized = ensureSshFlags(normalized)
	normalized = ensureScpFlags(normalized)

	// apt/dpkg: prepend DEBIAN_FRONTEND=noninteractive
	if (/\b(apt|apt-get|dpkg)\b/i.test(normalized) && !/DEBIAN_FRONTEND/i.test(normalized)) {
		normalized = `DEBIAN_FRONTEND=noninteractive ${normalized}`
	}

	// Package manager/installers: make common operations non-interactive
	if (/\bapt(-get)?\s+(install|remove|upgrade|dist-upgrade)\b/i.test(normalized) && !/\s(-y|--yes)\b/i.test(normalized)) normalized += ' -y'
	if (/\b(dnf|yum)\s+(install|remove|update|upgrade)\b/i.test(normalized) && !/\s(-y|--assumeyes)\b/i.test(normalized)) normalized += ' -y'
	if (/\bzypper\s+(install|remove|update|up)\b/i.test(normalized) && !/\s(-n|--non-interactive)\b/i.test(normalized)) normalized += ' -n'
	if (/\bpacman\s+-[SUR]\b/i.test(normalized) && !/\s--noconfirm\b/i.test(normalized)) normalized += ' --noconfirm'
	if (/\bpip(3)?\s+(install|uninstall)\b/i.test(normalized) && !/\s--no-input\b/i.test(normalized)) normalized += ' --no-input'
	if (/\bnpm\s+init\b/i.test(normalized) && !/\s(-y|--yes)\b/i.test(normalized)) normalized += ' -y'
	if (/\byarn\s+init\b/i.test(normalized) && !/\s(-y|--yes)\b/i.test(normalized)) normalized += ' -y'
	if (/\bpnpm\s+init\b/i.test(normalized) && !/\s(-y|--yes)\b/i.test(normalized)) normalized += ' -y'

	// rsync: add --progress to keep output flowing (avoids inactivity timeout)
	if (/^\s*rsync\b/i.test(normalized) && !/\s--progress\b/i.test(normalized) && !/\s-q\b/i.test(normalized)) normalized = normalized.replace(/^(\s*rsync)/, '$1 --progress')

	// curl: add -fsSL if no explicit flags
	if (/^\s*curl\s/i.test(normalized) && !/\s-[a-zA-Z]*[fsSLvVoOI]/i.test(normalized)) normalized = normalized.replace(/^(\s*curl)/, '$1 -fsSL')

	// wget: add -q if no verbosity flag
	if (/^\s*wget\s/i.test(normalized) && !/\s-(q|v|-verbose|-quiet)\b/i.test(normalized)) normalized = normalized.replace(/^(\s*wget)/, '$1 -q')

	// certbot: add --non-interactive --agree-tos
	if (/\bcertbot\b/i.test(normalized) && !/--non-interactive\b/i.test(normalized)) normalized = normalized.replace(/\bcertbot\b/, 'certbot --non-interactive --agree-tos')

	// adduser: add --disabled-password --gecos ""
	if (/^\s*adduser\s/i.test(normalized) && !/--disabled-password\b/i.test(normalized) && !/--system\b/i.test(normalized)) normalized = normalized.replace(/^(\s*adduser)/, '$1 --disabled-password --gecos ""')

	// ssh-keygen: add -N "" (empty passphrase) if no -N flag
	if (/^\s*ssh-keygen\b/i.test(normalized) && !/\s-N\s/i.test(normalized)) normalized = normalized.replace(/^(\s*ssh-keygen)/, '$1 -N ""')

	// docker run: add -d if no detach/interactive flag (prevent stdin grab)
	if (/^\s*(sudo\s+)?docker\s+run\b/i.test(normalized) && !/\s(-d|--detach|-it|--interactive|-i\s)\b/i.test(normalized)) normalized = normalized.replace(/\bdocker\s+run\b/, 'docker run -d')

	// docker compose up: add -d if no detach flag
	if (/^\s*(sudo\s+)?docker[\s-]compose\s+up\b/i.test(normalized) && !/\s(-d|--detach)\b/i.test(normalized)) normalized = normalized.replace(/\bup\b/, 'up -d')

	// sudo: add -n (non-interactive, fail instead of prompting) if no -S/-n flag and not piped
	if (/^\s*sudo\s/i.test(normalized) && !/\s(-n|-S|--stdin)\b/i.test(normalized) && !/\|\s*sudo\b/i.test(normalized)) normalized = normalized.replace(/^(\s*sudo)/, '$1 -n')

	return normalized
}

const normalizeCommandForNonInteractiveOps = (command: string) => {
	const parts = command.split(/(\&\&|\|\||;)/)
	const normalized = parts
		.map(part => {
			if (part === '&&' || part === '||' || part === ';') return part
			return normalizeSegmentForNonInteractive(part)
		})
		.join(' ')
		.replace(/\s+/g, ' ')
		.trim()
	return `${NON_INTERACTIVE_ENV_PREFIX} ${normalized}`.trim()
}


// We are NOT checking to make sure in workspace
const validateURI = (uriStr: unknown) => {
	if (uriStr === null) throw new Error(`Invalid LLM output: uri was null.`)
	if (typeof uriStr !== 'string') throw new Error(`Invalid LLM output format: Provided uri must be a string, but it's a(n) ${typeof uriStr}. Full value: ${JSON.stringify(uriStr)}.`)
	for (const pat of PLACEHOLDER_PATTERNS) {
		if (pat.test(uriStr)) {
			throw new Error(`Invalid URI contains placeholder text (matched: ${pat}). Use a real absolute path discovered from the environment with: whoami; echo $HOME; pwd.`)
		}
	}

	// Check if it's already a full URI with scheme (e.g., vscode-remote://, file://, etc.)
	// Look for :// pattern which indicates a scheme is present
	// Examples of supported URIs:
	// - vscode-remote://wsl+Ubuntu/home/user/file.txt (WSL)
	// - vscode-remote://ssh-remote+myserver/home/user/file.txt (SSH)
	// - file:///home/user/file.txt (local file with scheme)
	// - /home/user/file.txt (local file path, will be converted to file://)
	// - C:\Users\file.txt (Windows local path, will be converted to file://)
	if (uriStr.includes('://')) {
		try {
			const uri = URI.parse(uriStr)
			return uri
		} catch (e) {
			// If parsing fails, it's a malformed URI
			throw new Error(`Invalid URI format: ${uriStr}. Error: ${e}`)
		}
	} else {
		// No scheme present, treat as file path
		// This handles regular file paths like /home/user/file.txt or C:\Users\file.txt
		const uri = URI.file(uriStr)
		return uri
	}
}

const validateOptionalURI = (uriStr: unknown) => {
	if (isFalsy(uriStr)) return null
	return validateURI(uriStr)
}

const validateOptionalStr = (argName: string, str: unknown) => {
	if (isFalsy(str)) return null
	return validateStr(argName, str)
}


const validatePageNum = (pageNumberUnknown: unknown) => {
	if (!pageNumberUnknown) return 1
	const parsedInt = Number.parseInt(pageNumberUnknown + '')
	if (!Number.isInteger(parsedInt)) throw new Error(`Page number was not an integer: "${pageNumberUnknown}".`)
	if (parsedInt < 1) throw new Error(`Invalid LLM output format: Specified page number must be 1 or greater: "${pageNumberUnknown}".`)
	return parsedInt
}

const validateNumber = (numStr: unknown, opts: { default: number | null }) => {
	if (typeof numStr === 'number')
		return numStr
	if (isFalsy(numStr)) return opts.default

	if (typeof numStr === 'string') {
		const parsedInt = Number.parseInt(numStr + '')
		if (!Number.isInteger(parsedInt)) return opts.default
		return parsedInt
	}

	return opts.default
}

const validateProposedTerminalId = (terminalIdUnknown: unknown) => {
	if (!terminalIdUnknown) throw new Error(`A value for terminalID must be specified, but the value was "${terminalIdUnknown}"`)
	const terminalId = terminalIdUnknown + ''
	return terminalId
}

const validateBoolean = (b: unknown, opts: { default: boolean }) => {
	if (typeof b === 'string') {
		if (b === 'true') return true
		if (b === 'false') return false
	}
	if (typeof b === 'boolean') {
		return b
	}
	return opts.default
}

const withLineNumbers = (content: string, startLineNumber: number) => {
	if (!content) return ''
	const lines = content.split('\n')
	return lines
		.map((line, idx) => `${startLineNumber + idx}: ${line}`)
		.join('\n')
}


const checkIfIsFolder = (uriStr: string) => {
	uriStr = uriStr.trim()
	if (uriStr.endsWith('/') || uriStr.endsWith('\\')) return true
	return false
}

export interface IToolsService {
	readonly _serviceBrand: undefined;
	validateParams: ValidateBuiltinParams;
	callTool: CallBuiltinTool;
	stringOfResult: BuiltinToolResultToString;
	resolveQuestionResponses(responses: import('../common/toolsServiceTypes.js').AskQuestionResponses): void;
}

export const IToolsService = createDecorator<IToolsService>('ToolsService');

export class ToolsService implements IToolsService {

	readonly _serviceBrand: undefined;

	public validateParams: ValidateBuiltinParams;
	public callTool: CallBuiltinTool;
	public stringOfResult: BuiltinToolResultToString;

	private _pendingQuestionResolver: ((responses: import('../common/toolsServiceTypes.js').AskQuestionResponses) => void) | null = null;

	resolveQuestionResponses(responses: import('../common/toolsServiceTypes.js').AskQuestionResponses) {
		if (this._pendingQuestionResolver) {
			this._pendingQuestionResolver(responses)
			this._pendingQuestionResolver = null
		}
	}

	constructor(
		@IFileService fileService: IFileService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@ISearchService searchService: ISearchService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IVoidModelService voidModelService: IVoidModelService,
		@IEditCodeService editCodeService: IEditCodeService,
		@ITerminalToolService private readonly terminalToolService: ITerminalToolService,
		@IVoidCommandBarService private readonly commandBarService: IVoidCommandBarService,
		@IDirectoryStrService private readonly directoryStrService: IDirectoryStrService,
		@IMarkerService private readonly markerService: IMarkerService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
		@IRemoteExecutionService private readonly remoteExecutionService: IRemoteExecutionService,
	) {
		const queryBuilder = instantiationService.createInstance(QueryBuilder);

		this.validateParams = {
			read_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, start_line: startLineUnknown, end_line: endLineUnknown, page_number: pageNumberUnknown } = params
				const uri = validateURI(uriStr)
				const pageNumber = validatePageNum(pageNumberUnknown)

				let startLine = validateNumber(startLineUnknown, { default: null })
				let endLine = validateNumber(endLineUnknown, { default: null })

				if (startLine !== null && startLine < 1) startLine = null
				if (endLine !== null && endLine < 1) endLine = null

				return { uri, startLine, endLine, pageNumber }
			},
			ls_dir: (params: RawToolParamsObj) => {
				const { uri: uriStr, page_number: pageNumberUnknown } = params

				const uri = validateURI(uriStr)
				const pageNumber = validatePageNum(pageNumberUnknown)
				return { uri, pageNumber }
			},
			get_dir_tree: (params: RawToolParamsObj) => {
				const { uri: uriStr, } = params
				const uri = validateURI(uriStr)
				return { uri }
			},
			search_pathnames_only: (params: RawToolParamsObj) => {
				const {
					query: queryUnknown,
					search_in_folder: includeUnknown,
					page_number: pageNumberUnknown
				} = params

				const queryStr = validateStr('query', queryUnknown)
				const pageNumber = validatePageNum(pageNumberUnknown)
				const includePattern = validateOptionalStr('include_pattern', includeUnknown)

				return { query: queryStr, includePattern, pageNumber }

			},
			search_for_files: (params: RawToolParamsObj) => {
				const {
					query: queryUnknown,
					search_in_folder: searchInFolderUnknown,
					is_regex: isRegexUnknown,
					page_number: pageNumberUnknown
				} = params
				const queryStr = validateStr('query', queryUnknown)
				const pageNumber = validatePageNum(pageNumberUnknown)
				const searchInFolder = validateOptionalURI(searchInFolderUnknown)
				const isRegex = validateBoolean(isRegexUnknown, { default: false })
				return {
					query: queryStr,
					isRegex,
					searchInFolder,
					pageNumber
				}
			},
			search_in_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, query: queryUnknown, is_regex: isRegexUnknown } = params;
				const uri = validateURI(uriStr);
				const query = validateStr('query', queryUnknown);
				const isRegex = validateBoolean(isRegexUnknown, { default: false });
				return { uri, query, isRegex };
			},

			read_lint_errors: (params: RawToolParamsObj) => {
				const {
					uri: uriUnknown,
				} = params
				const uri = validateURI(uriUnknown)
				return { uri }
			},

			// ---

			create_file_or_folder: (params: RawToolParamsObj) => {
				const { uri: uriUnknown } = params
				const uri = validateURI(uriUnknown)
				const uriStr = validateStr('uri', uriUnknown)
				const isFolder = checkIfIsFolder(uriStr)
				return { uri, isFolder }
			},

			delete_file_or_folder: (params: RawToolParamsObj) => {
				const { uri: uriUnknown, is_recursive: isRecursiveUnknown } = params
				const uri = validateURI(uriUnknown)
				const isRecursive = validateBoolean(isRecursiveUnknown, { default: false })
				const uriStr = validateStr('uri', uriUnknown)
				const isFolder = checkIfIsFolder(uriStr)
				return { uri, isRecursive, isFolder }
			},

			rewrite_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, new_content: newContentUnknown } = params
				const uri = validateURI(uriStr)
				const newContent = validateStr('newContent', newContentUnknown)
				return { uri, newContent }
			},

			edit_file: (params: RawToolParamsObj) => {
				const { uri: uriStr, search_replace_blocks: searchReplaceBlocksUnknown } = params
				const uri = validateURI(uriStr)
				const searchReplaceBlocks = validateStr('searchReplaceBlocks', searchReplaceBlocksUnknown)
				return { uri, searchReplaceBlocks }
			},

			// ---

			run_command: (params: RawToolParamsObj) => {
				const { command: commandUnknown, cwd: cwdUnknown } = params
				const command = normalizeCommandForNonInteractiveOps(validateCommandString(commandUnknown))
				const cwd = validateOptionalStr('cwd', cwdUnknown)
				const terminalId = generateUuid()
				const rawTimeout = validateNumber(params.timeout_sec, { default: null })
				const timeoutSec = rawTimeout !== null ? Math.min(Math.max(rawTimeout, 1), 300) : null
				return { command, cwd, terminalId, timeoutSec }
			},
			read_terminal: (params: RawToolParamsObj) => {
				const { terminal_id: terminalIdUnknown } = params
				const terminalId = validateProposedTerminalId(terminalIdUnknown)
				return { terminalId }
			},
			run_persistent_command: (params: RawToolParamsObj) => {
				const { command: commandUnknown, persistent_terminal_id: persistentTerminalIdUnknown } = params;
				const command = normalizeCommandForNonInteractiveOps(validateCommandString(commandUnknown));
				const persistentTerminalId = validateProposedTerminalId(persistentTerminalIdUnknown)
				return { command, persistentTerminalId };
			},
			open_persistent_terminal: (params: RawToolParamsObj) => {
				const { cwd: cwdUnknown } = params;
				const cwd = validateOptionalStr('cwd', cwdUnknown)
				// No parameters needed; will open a new background terminal
				return { cwd };
			},
			kill_persistent_terminal: (params: RawToolParamsObj) => {
				const { persistent_terminal_id: terminalIdUnknown } = params;
				const persistentTerminalId = validateProposedTerminalId(terminalIdUnknown);
				return { persistentTerminalId };
			},
			open_ssh_session: (params: RawToolParamsObj) => {
				const host = validateStr('host', params.host).trim();
				const username = validateOptionalStr('username', params.username);
				const port = validateNumber(params.port, { default: null });
				return { host, username, port };
			},
			run_remote_command: (params: RawToolParamsObj) => {
				const sessionId = validateStr('session_id', params.session_id).trim();
				const command = normalizeCommandForNonInteractiveOps(validateCommandString(params.command));
				const cwd = validateOptionalStr('cwd', params.cwd);
				const terminalId = generateUuid();
				const rawTimeout = validateNumber(params.timeout_sec, { default: null })
				const timeoutSec = rawTimeout !== null ? Math.min(Math.max(rawTimeout, 1), 300) : null
				return { sessionId, command, cwd, terminalId, timeoutSec };
			},
			close_ssh_session: (params: RawToolParamsObj) => {
				const sessionId = validateStr('session_id', params.session_id).trim();
				return { sessionId };
			},
			write_remote_file: (params: RawToolParamsObj) => {
				const sessionId = validateStr('session_id', params.session_id).trim();
				const remotePath = validateStr('remote_path', params.remote_path).trim();
				const content = validateStr('content', params.content);
				if (content.length > 65536) throw new Error('Content exceeds 64KB limit. Use copy_to_remote for larger files.')
				const useSudo = params.use_sudo === true || params.use_sudo === 'true'
				const terminalId = generateUuid();
				return { sessionId, remotePath, content, useSudo, terminalId };
			},
			read_remote_file: (params: RawToolParamsObj) => {
				const sessionId = validateStr('session_id', params.session_id).trim();
				const remotePath = validateStr('remote_path', params.remote_path).trim();
				const useSudo = params.use_sudo === true || params.use_sudo === 'true'
				const maxLines = validateNumber(params.max_lines, { default: 500 }) ?? 500
				const terminalId = generateUuid();
				return { sessionId, remotePath, useSudo, maxLines, terminalId };
			},
			copy_to_remote: (params: RawToolParamsObj) => {
				const localPath = validateStr('local_path', params.local_path).trim();
				const sessionId = validateStr('session_id', params.session_id).trim();
				const remotePath = validateStr('remote_path', params.remote_path).trim();
				const terminalId = generateUuid();
				return { localPath, sessionId, remotePath, terminalId };
			},
			review_pr_changes: (params: RawToolParamsObj) => {
				const baseBranch = validateOptionalStr('base_branch', params.base_branch);
				const terminalId = generateUuid();
				return { baseBranch, terminalId };
			},
			ask_question: (params: RawToolParamsObj) => {
				let questionsRaw = params.questions
				if (typeof questionsRaw === 'string') {
					try { questionsRaw = JSON.parse(questionsRaw) } catch { throw new Error('ask_question: questions must be a valid JSON array.') }
				}
				if (!Array.isArray(questionsRaw) || questionsRaw.length === 0) throw new Error('ask_question: questions must be a non-empty array.')
				const questions: AskQuestionItem[] = questionsRaw.map((q: any) => {
					if (!q.id || !q.prompt || !Array.isArray(q.options) || q.options.length < 2) {
						throw new Error(`ask_question: each question needs id, prompt, and at least 2 options. Got: ${JSON.stringify(q)}`)
					}
					return {
						id: String(q.id),
						prompt: String(q.prompt),
						options: q.options.map((o: any) => ({ id: String(o.id), label: String(o.label) })),
						allowMultiple: q.allow_multiple === true || q.allow_multiple === 'true',
					}
				})
				return { questions };
			},

		}


		this.callTool = {
			read_file: async ({ uri, startLine, endLine, pageNumber }) => {
				await voidModelService.initializeModel(uri)
				const { model } = await voidModelService.getModelSafe(uri)
				if (model === null) { throw new Error(`No contents; File does not exist.`) }

				let contents: string
				if (startLine === null && endLine === null) {
					contents = model.getValue(EndOfLinePreference.LF)
				}
				else {
					const startLineNumber = startLine === null ? 1 : startLine
					const endLineNumber = endLine === null ? model.getLineCount() : endLine
					contents = model.getValueInRange({ startLineNumber, startColumn: 1, endLineNumber, endColumn: Number.MAX_SAFE_INTEGER }, EndOfLinePreference.LF)
				}

				const totalNumLines = model.getLineCount()

				const fromIdx = MAX_FILE_CHARS_PAGE * (pageNumber - 1)
				const toIdx = MAX_FILE_CHARS_PAGE * pageNumber - 1
				const fileContents = contents.slice(fromIdx, toIdx + 1) // paginate
				const hasNextPage = (contents.length - 1) - toIdx >= 1
				const totalFileLen = contents.length
				return { result: { fileContents, totalFileLen, hasNextPage, totalNumLines } }
			},

			ls_dir: async ({ uri, pageNumber }) => {
				const dirResult = await computeDirectoryTree1Deep(fileService, uri, pageNumber)
				return { result: dirResult }
			},

			get_dir_tree: async ({ uri }) => {
				const str = await this.directoryStrService.getDirectoryStrTool(uri)
				return { result: { str } }
			},

			search_pathnames_only: async ({ query: queryStr, includePattern, pageNumber }) => {

				const query = queryBuilder.file(workspaceContextService.getWorkspace().folders.map(f => f.uri), {
					filePattern: queryStr,
					includePattern: includePattern ?? undefined,
					sortByScore: true, // makes results 10x better
				})
				const data = await searchService.fileSearch(query, CancellationToken.None)

				const fromIdx = MAX_CHILDREN_URIs_PAGE * (pageNumber - 1)
				const toIdx = MAX_CHILDREN_URIs_PAGE * pageNumber - 1
				const uris = data.results
					.slice(fromIdx, toIdx + 1) // paginate
					.map(({ resource, results }) => resource)

				const hasNextPage = (data.results.length - 1) - toIdx >= 1
				return { result: { uris, hasNextPage } }
			},

			search_for_files: async ({ query: queryStr, isRegex, searchInFolder, pageNumber }) => {
				const searchFolders = searchInFolder === null ?
					workspaceContextService.getWorkspace().folders.map(f => f.uri)
					: [searchInFolder]

				const query = queryBuilder.text({
					pattern: queryStr,
					isRegExp: isRegex,
				}, searchFolders)

				const data = await searchService.textSearch(query, CancellationToken.None)

				const fromIdx = MAX_CHILDREN_URIs_PAGE * (pageNumber - 1)
				const toIdx = MAX_CHILDREN_URIs_PAGE * pageNumber - 1
				const uris = data.results
					.slice(fromIdx, toIdx + 1) // paginate
					.map(({ resource, results }) => resource)

				const hasNextPage = (data.results.length - 1) - toIdx >= 1
				return { result: { queryStr, uris, hasNextPage } }
			},
			search_in_file: async ({ uri, query, isRegex }) => {
				await voidModelService.initializeModel(uri);
				const { model } = await voidModelService.getModelSafe(uri);
				if (model === null) { throw new Error(`No contents; File does not exist.`); }
				const contents = model.getValue(EndOfLinePreference.LF);
				const contentOfLine = contents.split('\n');
				const totalLines = contentOfLine.length;
				const regex = isRegex ? new RegExp(query) : null;
				const lines: number[] = []
				for (let i = 0; i < totalLines; i++) {
					const line = contentOfLine[i];
					if ((isRegex && regex!.test(line)) || (!isRegex && line.includes(query))) {
						const matchLine = i + 1;
						lines.push(matchLine);
					}
				}
				return { result: { lines } };
			},

			read_lint_errors: async ({ uri }) => {
				await timeout(1000)
				const { lintErrors } = this._getLintErrors(uri)
				return { result: { lintErrors } }
			},

			// ---

			create_file_or_folder: async ({ uri, isFolder }) => {
				if (isFolder)
					await fileService.createFolder(uri)
				else {
					await fileService.createFile(uri)
				}
				return { result: {} }
			},

			delete_file_or_folder: async ({ uri, isRecursive }) => {
				await fileService.del(uri, { recursive: isRecursive })
				return { result: {} }
			},

			rewrite_file: async ({ uri, newContent }) => {
				await voidModelService.initializeModel(uri)
				if (this.commandBarService.getStreamState(uri) === 'streaming') {
					throw new Error(`Another LLM is currently making changes to this file. Please stop streaming for now and ask the user to resume later.`)
				}
				await editCodeService.callBeforeApplyOrEdit(uri)
				editCodeService.instantlyRewriteFile({ uri, newContent })
				// at end, get lint errors
				const lintErrorsPromise = Promise.resolve().then(async () => {
					await timeout(2000)
					const { lintErrors } = this._getLintErrors(uri)
					return { lintErrors }
				})
				return { result: lintErrorsPromise }
			},

			edit_file: async ({ uri, searchReplaceBlocks }) => {
				await voidModelService.initializeModel(uri)
				if (this.commandBarService.getStreamState(uri) === 'streaming') {
					throw new Error(`Another LLM is currently making changes to this file. Please stop streaming for now and ask the user to resume later.`)
				}
				await editCodeService.callBeforeApplyOrEdit(uri)
				editCodeService.instantlyApplySearchReplaceBlocks({ uri, searchReplaceBlocks })

				// at end, get lint errors
				const lintErrorsPromise = Promise.resolve().then(async () => {
					await timeout(2000)
					const { lintErrors } = this._getLintErrors(uri)
					return { lintErrors }
				})

				return { result: lintErrorsPromise }
			},
			// ---
			run_command: async ({ command, cwd, terminalId, timeoutSec }) => {
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(command, { type: 'temporary', cwd, terminalId }, timeoutSec ? { inactivityTimeoutSec: timeoutSec } : undefined)
				return { result: resPromise, interruptTool: interrupt }
			},
			read_terminal: async ({ terminalId }) => {
				const result = await this.terminalToolService.readTerminal(terminalId)
				return { result: { result } }
			},
			run_persistent_command: async ({ command, persistentTerminalId }) => {
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(command, { type: 'persistent', persistentTerminalId })
				return { result: resPromise, interruptTool: interrupt }
			},
			open_persistent_terminal: async ({ cwd }) => {
				const persistentTerminalId = await this.terminalToolService.createPersistentTerminal({ cwd })
				return { result: { persistentTerminalId } }
			},
			kill_persistent_terminal: async ({ persistentTerminalId }) => {
				// Close the background terminal by sending exit
				await this.terminalToolService.killPersistentTerminal(persistentTerminalId)
				return { result: {} }
			},
			open_ssh_session: async ({ host, username, port }) => {
				const session = this.remoteExecutionService.openSession({ host, username, port });
				this.remoteExecutionService.ensureRemoteAllowed(session);
				return { result: { sessionId: session.sessionId, target: this.remoteExecutionService.sshTarget(session) } };
			},
			run_remote_command: async ({ sessionId, command, cwd, terminalId, timeoutSec }) => {
				const session = this.remoteExecutionService.getSession(sessionId);
				if (!session) throw new Error(`Remote session "${sessionId}" was not found.`);
				this.remoteExecutionService.ensureRemoteAllowed(session);

				const target = this.remoteExecutionService.sshTarget(session);
				const portPart = session.port ? `-p ${session.port} ` : '';
				const remoteCommand = cwd ? `cd ${shellEscapeSingle(cwd)} && ${command}` : command;
				// Force SSH calls to be non-interactive so agent runs fail fast instead of hanging on prompts.
				const nonInteractiveOpts = '-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10';
				const sshCommand = `ssh ${nonInteractiveOpts} ${portPart}${shellEscapeSingle(target)} ${shellEscapeSingle(remoteCommand)}`;
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(sshCommand, { type: 'temporary', cwd: null, terminalId }, timeoutSec ? { inactivityTimeoutSec: timeoutSec } : undefined);
				return {
					result: resPromise.then(res => ({ ...res, target })),
					interruptTool: interrupt
				};
			},
			close_ssh_session: async ({ sessionId }) => {
				this.remoteExecutionService.closeSession(sessionId);
				return { result: {} };
			},
			write_remote_file: async ({ sessionId, remotePath, content, useSudo, terminalId }) => {
				const session = this.remoteExecutionService.getSession(sessionId);
				if (!session) throw new Error(`Remote session "${sessionId}" was not found.`);
				this.remoteExecutionService.ensureRemoteAllowed(session);
				const target = this.remoteExecutionService.sshTarget(session);
				const portPart = session.port ? `-p ${session.port} ` : '';
				const nonInteractiveOpts = '-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10';
				const b64 = Buffer.from(content, 'utf-8').toString('base64');
				const teeCmd = useSudo ? `sudo -n tee ${shellEscapeSingle(remotePath)}` : `tee ${shellEscapeSingle(remotePath)}`;
				const sshCommand = `echo ${shellEscapeSingle(b64)} | ssh ${nonInteractiveOpts} ${portPart}${shellEscapeSingle(target)} "base64 -d | ${teeCmd} > /dev/null"`;
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(sshCommand, { type: 'temporary', cwd: null, terminalId });
				return { result: resPromise, interruptTool: interrupt };
			},
			read_remote_file: async ({ sessionId, remotePath, useSudo, maxLines, terminalId }) => {
				const session = this.remoteExecutionService.getSession(sessionId);
				if (!session) throw new Error(`Remote session "${sessionId}" was not found.`);
				this.remoteExecutionService.ensureRemoteAllowed(session);
				const target = this.remoteExecutionService.sshTarget(session);
				const portPart = session.port ? `-p ${session.port} ` : '';
				const nonInteractiveOpts = '-o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10';
				const catCmd = useSudo ? `sudo -n head -n ${maxLines} ${shellEscapeSingle(remotePath)}` : `head -n ${maxLines} ${shellEscapeSingle(remotePath)}`;
				const sshCommand = `ssh ${nonInteractiveOpts} ${portPart}${shellEscapeSingle(target)} ${shellEscapeSingle(catCmd)}`;
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(sshCommand, { type: 'temporary', cwd: null, terminalId });
				return { result: resPromise, interruptTool: interrupt };
			},
			copy_to_remote: async ({ localPath, sessionId, remotePath, terminalId }) => {
				const session = this.remoteExecutionService.getSession(sessionId);
				if (!session) throw new Error(`Remote session "${sessionId}" was not found.`);
				this.remoteExecutionService.ensureRemoteAllowed(session);
				const target = this.remoteExecutionService.sshTarget(session);
				const portPart = session.port ? `-P ${session.port} ` : '';
				const scpCommand = `scp -B -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 ${portPart}${shellEscapeSingle(localPath)} ${shellEscapeSingle(target)}:${shellEscapeSingle(remotePath)}`;
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(scpCommand, { type: 'temporary', cwd: null, terminalId });
				return { result: resPromise, interruptTool: interrupt };
			},
			review_pr_changes: async ({ baseBranch, terminalId }) => {
				const base = (baseBranch ?? 'main').trim() || 'main';
				const reviewCommand = `git diff --name-only ${base}...HEAD && echo '__VOID_SPLIT__' && git diff --unified=0 ${base}...HEAD`;
				const { resPromise, interrupt } = await this.terminalToolService.runCommand(reviewCommand, { type: 'temporary', cwd: null, terminalId });
				const result = resPromise.then(({ result: output, resolveReason }) => {
					const [filePart, diffPart = ''] = output.split('__VOID_SPLIT__');
					const files = filePart
						.split('\n')
						.map(s => s.trim())
						.filter(s => !!s && !s.startsWith('$ '));
					const risks: string[] = [];
					if (/TODO|FIXME/i.test(diffPart)) risks.push('Found TODO/FIXME markers in the diff.');
					if (/console\.log\(/.test(diffPart)) risks.push('Found console.log statements; verify debug logs are removed.');
					if (/password|secret|token/i.test(diffPart)) risks.push('Potential secret-sensitive terms changed; manually verify no credentials are exposed.');
					if (files.length > 20) risks.push(`Large scope PR (${files.length} files changed), increase review depth.`);
					const findings = risks.length ? risks.map((r, i) => `${i + 1}. ${r}`).join('\n') : 'No high-signal heuristic findings detected.';
					return { findings, files, diffSummary: diffPart.slice(0, 8000) || '(no diff output)', resolveReason };
				});
				return { result, interruptTool: interrupt };
			},
			ask_question: async ({ questions }) => {
				const resultPromise = new Promise<{ responses: import('../common/toolsServiceTypes.js').AskQuestionResponses }>((resolve) => {
					this._pendingQuestionResolver = (responses) => resolve({ responses })
				})
				return { result: resultPromise };
			},
		}


		const nextPageStr = (hasNextPage: boolean) => hasNextPage ? '\n\n(more on next page...)' : ''
		const previewOfFile = (uri: URI) => {
			const { model } = voidModelService.getModel(uri)
			if (!model) return null
			const full = model.getValue(EndOfLinePreference.LF)
			const maxChars = 1200
			const preview = full.slice(0, maxChars)
			const truncated = full.length > maxChars
			return { preview, truncated, totalLen: full.length, totalLines: model.getLineCount() }
		}

		const stringifyLintErrors = (lintErrors: LintErrorItem[]) => {
			return lintErrors
				.map((e, i) => `Error ${i + 1}:\nLines Affected: ${e.startLineNumber}-${e.endLineNumber}\nError message:${e.message}`)
				.join('\n\n')
				.substring(0, MAX_FILE_CHARS_PAGE)
		}

		// given to the LLM after the call for successful tool calls
		this.stringOfResult = {
			read_file: (params, result) => {
				const startLine = params.startLine ?? 1
				const lineNumbered = withLineNumbers(result.fileContents, startLine)
				return `${params.uri.fsPath}\n\`\`\`\n${lineNumbered}\n\`\`\`${nextPageStr(result.hasNextPage)}${result.hasNextPage ? `\nMore info because truncated: this file has ${result.totalNumLines} lines, or ${result.totalFileLen} characters.` : ''}`
			},
			ls_dir: (params, result) => {
				const dirTreeStr = stringifyDirectoryTree1Deep(params, result)
				return dirTreeStr // + nextPageStr(result.hasNextPage) // already handles num results remaining
			},
			get_dir_tree: (params, result) => {
				return result.str
			},
			search_pathnames_only: (params, result) => {
				return result.uris.map(uri => uri.fsPath).join('\n') + nextPageStr(result.hasNextPage)
			},
			search_for_files: (params, result) => {
				return result.uris.map(uri => uri.fsPath).join('\n') + nextPageStr(result.hasNextPage)
			},
			search_in_file: (params, result) => {
				const { model } = voidModelService.getModel(params.uri)
				if (!model) return '<Error getting string of result>'
				const lines = result.lines.map(n => {
					const lineContent = model.getValueInRange({ startLineNumber: n, startColumn: 1, endLineNumber: n, endColumn: Number.MAX_SAFE_INTEGER }, EndOfLinePreference.LF)
					return `Line ${n}:\n\`\`\`\n${lineContent}\n\`\`\``
				}).join('\n\n');
				return lines;
			},
			read_lint_errors: (params, result) => {
				return result.lintErrors ?
					stringifyLintErrors(result.lintErrors)
					: 'No lint errors found.'
			},
			// ---
			create_file_or_folder: (params, result) => {
				if (params.isFolder) {
					return `Folder ${params.uri.fsPath} was created successfully.`
				}
				const preview = previewOfFile(params.uri)
				const previewStr = preview
					? `\n\nFile snapshot:\n\`\`\`\n${preview.preview}${preview.truncated ? '\n... (truncated)' : ''}\n\`\`\`\n(total: ${preview.totalLines} lines, ${preview.totalLen} chars)`
					: ''
				return `File ${params.uri.fsPath} was created successfully.${previewStr}`
			},
			delete_file_or_folder: (params, result) => {
				return `URI ${params.uri.fsPath} successfully deleted.`
			},
			edit_file: (params, result) => {
				const lintErrsString = (
					this.voidSettingsService.state.globalSettings.includeToolLintErrors ?
						(result.lintErrors ? ` Lint errors found after change:\n${stringifyLintErrors(result.lintErrors)}.\nIf this is related to a change made while calling this tool, you might want to fix the error.`
							: ` No lint errors found.`)
						: '')
				const preview = previewOfFile(params.uri)
				const previewStr = preview
					? `\n\nUpdated file snapshot:\n\`\`\`\n${preview.preview}${preview.truncated ? '\n... (truncated)' : ''}\n\`\`\`\n(total: ${preview.totalLines} lines, ${preview.totalLen} chars)`
					: ''
				return `Change successfully made to ${params.uri.fsPath}.${lintErrsString}${previewStr}`
			},
			rewrite_file: (params, result) => {
				const lintErrsString = (
					this.voidSettingsService.state.globalSettings.includeToolLintErrors ?
						(result.lintErrors ? ` Lint errors found after change:\n${stringifyLintErrors(result.lintErrors)}.\nIf this is related to a change made while calling this tool, you might want to fix the error.`
							: ` No lint errors found.`)
						: '')
				const preview = previewOfFile(params.uri)
				const previewStr = preview
					? `\n\nUpdated file snapshot:\n\`\`\`\n${preview.preview}${preview.truncated ? '\n... (truncated)' : ''}\n\`\`\`\n(total: ${preview.totalLines} lines, ${preview.totalLen} chars)`
					: ''
				return `Change successfully made to ${params.uri.fsPath}.${lintErrsString}${previewStr}`
			},
			run_command: (params, result) => {
				const { resolveReason, result: result_, } = result
				if (resolveReason.type === 'done') {
					return `${result_}\n(exit code ${resolveReason.exitCode})${params.terminalId ? `\nterminal_id: ${params.terminalId}` : ''}`
				}
				if (resolveReason.type === 'timeout') {
					return `${result_}\nCommand timed out after ${MAX_TERMINAL_INACTIVE_TIME}s of no new output, but the process is still running (NOT killed). Use read_terminal with terminal_id: ${params.terminalId} to check progress. Poll every 10-15s until you see completion. Do NOT re-run the same command.`
				}
				throw new Error(`Unexpected internal error: Terminal command did not resolve with a valid reason.`)
			},
			read_terminal: (params, result) => {
				return `Terminal ${params.terminalId} output:\n${result.result}`
			},

			run_persistent_command: (params, result) => {
				const { resolveReason, result: result_, } = result
				const { persistentTerminalId } = params
				if (resolveReason.type === 'done') {
					return `${result_}\n(exit code ${resolveReason.exitCode})`
				}
				if (resolveReason.type === 'timeout') {
					return `${result_}\nCommand is still running in persistent terminal ${persistentTerminalId}. Output shown is from the first ${MAX_TERMINAL_BG_COMMAND_TIME}s. Use read_terminal to poll for more output.`
				}
				throw new Error(`Unexpected internal error: Terminal command did not resolve with a valid reason.`)
			},

			open_persistent_terminal: (_params, result) => {
				const { persistentTerminalId } = result;
				return `Successfully created persistent terminal. persistentTerminalId="${persistentTerminalId}"`;
			},
			kill_persistent_terminal: (params, _result) => {
				return `Successfully closed terminal "${params.persistentTerminalId}".`;
			},
			open_ssh_session: (_params, result) => {
				return `Opened SSH session ${result.sessionId} for target ${result.target}.`;
			},
			run_remote_command: (params, result) => {
				return `[remote ${result.target}] ${this.stringOfResult.run_command({ command: params.command, cwd: null, terminalId: params.terminalId }, { result: result.result, resolveReason: result.resolveReason })}`;
			},
			close_ssh_session: (params, _result) => {
				return `Closed SSH session "${params.sessionId}".`;
			},
			write_remote_file: (params, result) => {
				if (result.resolveReason.type === 'done' && result.resolveReason.exitCode === 0) {
					return `Successfully wrote ${params.content.length} bytes to ${params.remotePath} on remote host.`
				}
				return `write_remote_file result:\n${result.result}\nterminal_id: ${params.terminalId}`
			},
			read_remote_file: (params, result) => {
				if (result.resolveReason.type === 'done' && result.resolveReason.exitCode === 0) {
					return `Contents of ${params.remotePath}:\n${result.result}`
				}
				return `read_remote_file error:\n${result.result}\nterminal_id: ${params.terminalId}`
			},
			copy_to_remote: (params, result) => {
				if (result.resolveReason.type === 'done' && result.resolveReason.exitCode === 0) {
					return `Successfully copied ${params.localPath} to ${params.remotePath} on remote host.`
				}
				return `copy_to_remote result:\n${result.result}\nterminal_id: ${params.terminalId}`
			},
			review_pr_changes: (_params, result) => {
				const filesPreview = result.files.slice(0, 20).join('\n');
				return `PR review findings:\n${result.findings}\n\nChanged files:\n${filesPreview || '(none)'}\n\nDiff excerpt:\n${result.diffSummary}`;
			},
			ask_question: (_params, result) => {
				const entries = Object.entries(result.responses);
				if (entries.length === 0) return 'The user has not yet responded to the questions.';
				return 'User responses:\n' + entries.map(([qId, ans]) => `- ${qId}: ${Array.isArray(ans) ? ans.join(', ') : ans}`).join('\n');
			},
		}



	}


	private _getLintErrors(uri: URI): { lintErrors: LintErrorItem[] | null } {
		const lintErrors = this.markerService
			.read({ resource: uri })
			.filter(l => l.severity === MarkerSeverity.Error || l.severity === MarkerSeverity.Warning)
			.slice(0, 100)
			.map(l => ({
				code: typeof l.code === 'string' ? l.code : l.code?.value || '',
				message: (l.severity === MarkerSeverity.Error ? '(error) ' : '(warning) ') + l.message,
				startLineNumber: l.startLineNumber,
				endLineNumber: l.endLineNumber,
			} satisfies LintErrorItem))

		if (!lintErrors.length) return { lintErrors: null }
		return { lintErrors, }
	}


}

registerSingleton(IToolsService, ToolsService, InstantiationType.Eager);
