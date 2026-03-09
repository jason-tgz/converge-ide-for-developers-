#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const TASKS_DIR = path.join(ROOT, 'scripts', 'agent-bench', 'tasks');
const RUNS_DIR = path.join(ROOT, 'scripts', 'agent-bench', 'runs');
const HISTORY_DIR = path.join(RUNS_DIR, 'history');
const BASELINES_DIR = path.join(ROOT, 'scripts', 'agent-bench', 'baselines');

const usage = () => {
	console.log(`convergeIDE agent benchmark

Usage:
  node scripts/agent-bench/run-bench.mjs init [task-id|all]
  node scripts/agent-bench/run-bench.mjs score [task-id|all]
  node scripts/agent-bench/run-bench.mjs set-baseline [baseline-name]
  node scripts/agent-bench/run-bench.mjs compare [baseline-name]
  node scripts/agent-bench/run-bench.mjs trend
  node scripts/agent-bench/run-bench.mjs gate [baseline-name]
  node scripts/agent-bench/run-bench.mjs bootstrap-ci [baseline-name]

Examples:
  node scripts/agent-bench/run-bench.mjs init all
  node scripts/agent-bench/run-bench.mjs score all
  node scripts/agent-bench/run-bench.mjs set-baseline main
  node scripts/agent-bench/run-bench.mjs compare main
  node scripts/agent-bench/run-bench.mjs trend
  node scripts/agent-bench/run-bench.mjs gate main
  node scripts/agent-bench/run-bench.mjs bootstrap-ci main
`);
};

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const listTasks = () => {
	const names = fs.readdirSync(TASKS_DIR).filter(f => f.endsWith('.json'));
	return names.map(name => readJSON(path.join(TASKS_DIR, name)));
};

const ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true });

const writeFileSafe = (filePath, content) => {
	ensureDir(path.dirname(filePath));
	fs.writeFileSync(filePath, content, 'utf8');
};

const getTaskSelection = (taskArg) => {
	const tasks = listTasks();
	if (!taskArg || taskArg === 'all') return tasks;
	const found = tasks.find(t => t.id === taskArg);
	if (!found) throw new Error(`Task "${taskArg}" not found.`);
	return [found];
};

const initTasks = (selected) => {
	for (const task of selected) {
		const workspaceDir = path.join(RUNS_DIR, task.id, 'workspace');
		ensureDir(workspaceDir);

		for (const [relativePath, content] of Object.entries(task.initialFiles)) {
			writeFileSafe(path.join(workspaceDir, relativePath), content);
		}

		writeFileSafe(path.join(RUNS_DIR, task.id, 'PROMPT.md'), `${task.prompt.trim()}\n`);
	}

	console.log(`Initialized ${selected.length} benchmark workspace(s).`);
	console.log(`Open each workspace in convergeIDE and run the prompt from PROMPT.md.`);
	console.log(`Then run: node scripts/agent-bench/run-bench.mjs score ${selected.length === 1 ? selected[0].id : 'all'}`);
};

const checkFileExists = (workspaceDir, check) => {
	const target = path.join(workspaceDir, check.path);
	return {
		ok: fs.existsSync(target),
		message: `file_exists: ${check.path}`
	};
};

const checkFileContains = (workspaceDir, check, invert = false) => {
	const target = path.join(workspaceDir, check.path);
	if (!fs.existsSync(target)) {
		return { ok: false, message: `${invert ? 'file_not_contains' : 'file_contains'}: ${check.path} (file missing)` };
	}
	const text = fs.readFileSync(target, 'utf8');
	const ok = invert ? !text.includes(check.contains) : text.includes(check.contains);
	return {
		ok,
		message: `${invert ? 'file_not_contains' : 'file_contains'}: ${check.path} -> "${check.contains}"`
	};
};

const getByDotPath = (obj, dotPath) => {
	return dotPath.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
};

const checkJsonFieldEquals = (workspaceDir, check) => {
	const target = path.join(workspaceDir, check.path);
	if (!fs.existsSync(target)) return { ok: false, message: `json_field_equals: ${check.path} (file missing)` };
	const parsed = readJSON(target);
	const actual = getByDotPath(parsed, check.field);
	const ok = actual === check.equals;
	return { ok, message: `json_field_equals: ${check.path} -> ${check.field} === ${JSON.stringify(check.equals)}` };
};

const runCheck = (workspaceDir, check) => {
	switch (check.type) {
		case 'file_exists':
			return checkFileExists(workspaceDir, check);
		case 'file_contains':
			return checkFileContains(workspaceDir, check, false);
		case 'file_not_contains':
			return checkFileContains(workspaceDir, check, true);
		case 'json_field_equals':
			return checkJsonFieldEquals(workspaceDir, check);
		default:
			return { ok: false, message: `Unknown check type: ${check.type}` };
	}
};

const computeCapabilityScores = (tasks, taskSummaries) => {
	const capabilityAgg = {};
	const byId = new Map(taskSummaries.map(s => [s.taskId, s]));
	for (const task of tasks) {
		const summary = byId.get(task.id);
		if (!summary) continue;
		const capabilities = Array.isArray(task.capabilities) && task.capabilities.length
			? task.capabilities
			: ['general'];
		for (const capability of capabilities) {
			if (!capabilityAgg[capability]) capabilityAgg[capability] = { passed: 0, total: 0 };
			capabilityAgg[capability].passed += summary.passed;
			capabilityAgg[capability].total += summary.total;
		}
	}
	const scores = {};
	for (const [capability, agg] of Object.entries(capabilityAgg)) {
		scores[capability] = agg.total === 0 ? 0 : Math.round((agg.passed / agg.total) * 100);
	}
	return scores;
};

const capabilityMarkdown = (capabilityScores) => {
	const entries = Object.entries(capabilityScores).sort((a, b) => a[0].localeCompare(b[0]));
	if (entries.length === 0) return '- no capability scores available\n';
	let out = '';
	for (const [cap, score] of entries) {
		out += `- ${cap}: ${score}%\n`;
	}
	return out;
};

const scoreTasks = (selected) => {
	const summary = [];

	for (const task of selected) {
		const workspaceDir = path.join(RUNS_DIR, task.id, 'workspace');
		const checks = task.checks ?? [];
		const results = checks.map(check => runCheck(workspaceDir, check));
		const passed = results.filter(r => r.ok).length;
		const total = results.length;
		const score = total === 0 ? 0 : Math.round((passed / total) * 100);

		summary.push({ taskId: task.id, passed, total, score, results });
	}

	let out = '# Agent Benchmark Results\n\n';
	for (const item of summary) {
		out += `## ${item.taskId}\n`;
		out += `- score: ${item.score}% (${item.passed}/${item.total})\n`;
		for (const r of item.results) {
			out += `- ${r.ok ? 'PASS' : 'FAIL'}: ${r.message}\n`;
		}
		out += '\n';
	}

	const avg = summary.length === 0 ? 0 : Math.round(summary.reduce((a, b) => a + b.score, 0) / summary.length);
	const capabilityScores = computeCapabilityScores(selected, summary);
	out += `Overall score: ${avg}%\n`;
	out += `\nCapability subscores:\n${capabilityMarkdown(capabilityScores)}`;

	ensureDir(RUNS_DIR);
	ensureDir(HISTORY_DIR);
	const outPath = path.join(RUNS_DIR, 'results.md');
	fs.writeFileSync(outPath, out, 'utf8');
	const resultJSON = {
		timestamp: new Date().toISOString(),
		overall: avg,
		capabilities: capabilityScores,
		tasks: summary.map(item => ({
			taskId: item.taskId,
			score: item.score,
			passed: item.passed,
			total: item.total,
			results: item.results
		}))
	};
	const resultsJSONPath = path.join(RUNS_DIR, 'results.json');
	fs.writeFileSync(resultsJSONPath, JSON.stringify(resultJSON, null, 2), 'utf8');
	const historyPath = path.join(HISTORY_DIR, `${resultJSON.timestamp.replace(/[:.]/g, '-')}.json`);
	fs.writeFileSync(historyPath, JSON.stringify(resultJSON, null, 2), 'utf8');
	console.log(out);
	console.log(`Saved results to ${outPath}`);
	console.log(`Saved results JSON to ${resultsJSONPath}`);
	console.log(`Saved historical snapshot to ${historyPath}`);
	generateTrendReport();
};

const getLatestResultsPath = () => path.join(RUNS_DIR, 'results.json');

const setBaseline = (baselineName = 'main') => {
	const latestPath = getLatestResultsPath();
	if (!fs.existsSync(latestPath)) {
		throw new Error('No latest results.json found. Run score first.');
	}
	ensureDir(BASELINES_DIR);
	const baselinePath = path.join(BASELINES_DIR, `${baselineName}.json`);
	fs.copyFileSync(latestPath, baselinePath);
	console.log(`Baseline "${baselineName}" updated at ${baselinePath}`);
};

const compareWithBaseline = (baselineName = 'main') => {
	const latestPath = getLatestResultsPath();
	const baselinePath = path.join(BASELINES_DIR, `${baselineName}.json`);
	if (!fs.existsSync(latestPath)) throw new Error('No latest results.json found. Run score first.');
	if (!fs.existsSync(baselinePath)) throw new Error(`Baseline "${baselineName}" not found at ${baselinePath}.`);

	const latest = readJSON(latestPath);
	const baseline = readJSON(baselinePath);

	const byTask = (arr) => {
		const m = new Map();
		for (const item of arr) m.set(item.taskId, item);
		return m;
	};

	const latestTasks = byTask(latest.tasks ?? []);
	const baselineTasks = byTask(baseline.tasks ?? []);
	const allTaskIds = Array.from(new Set([...latestTasks.keys(), ...baselineTasks.keys()])).sort();
	const overallDelta = latest.overall - baseline.overall;
	const latestCaps = latest.capabilities ?? {};
	const baselineCaps = baseline.capabilities ?? {};
	const capNames = Array.from(new Set([...Object.keys(latestCaps), ...Object.keys(baselineCaps)])).sort();

	let out = '# Agent Benchmark Comparison\n\n';
	out += `Baseline: ${baselineName}\n`;
	out += `Latest overall: ${latest.overall}%\n`;
	out += `Baseline overall: ${baseline.overall}%\n`;
	out += `Delta: ${overallDelta >= 0 ? '+' : ''}${overallDelta}%\n\n`;

	for (const taskId of allTaskIds) {
		const latestTask = latestTasks.get(taskId);
		const baseTask = baselineTasks.get(taskId);
		const latestScore = latestTask?.score ?? null;
		const baseScore = baseTask?.score ?? null;
		const delta = latestScore == null || baseScore == null ? null : latestScore - baseScore;
		out += `- ${taskId}: latest=${latestScore ?? 'n/a'} baseline=${baseScore ?? 'n/a'} delta=${delta == null ? 'n/a' : `${delta >= 0 ? '+' : ''}${delta}`}\n`;
	}
	out += '\nCapability deltas:\n';
	for (const cap of capNames) {
		const l = latestCaps[cap];
		const b = baselineCaps[cap];
		const d = typeof l === 'number' && typeof b === 'number' ? l - b : null;
		out += `- ${cap}: latest=${l ?? 'n/a'} baseline=${b ?? 'n/a'} delta=${d == null ? 'n/a' : `${d >= 0 ? '+' : ''}${d}`}\n`;
	}

	const compareOutPath = path.join(RUNS_DIR, `compare-${baselineName}.md`);
	fs.writeFileSync(compareOutPath, out, 'utf8');
	console.log(out);
	console.log(`Saved comparison to ${compareOutPath}`);
};

const generateTrendReport = () => {
	ensureDir(HISTORY_DIR);
	const files = fs.readdirSync(HISTORY_DIR)
		.filter(name => name.endsWith('.json'))
		.sort();
	const points = files.map(name => readJSON(path.join(HISTORY_DIR, name)))
		.filter(item => typeof item.overall === 'number');
	if (points.length === 0) {
		const emptyPath = path.join(RUNS_DIR, 'trend.md');
		fs.writeFileSync(emptyPath, '# Agent Benchmark Trend\n\nNo historical runs yet.\n', 'utf8');
		console.log(`Saved trend report to ${emptyPath}`);
		return;
	}

	const maxScore = Math.max(...points.map(p => p.overall), 100);
	const bars = points.map((p, idx) => {
		const width = Math.max(1, Math.round((p.overall / maxScore) * 40));
		const shortTs = String(p.timestamp || '').slice(0, 10);
		return `- run ${idx + 1} (${shortTs}): ${'█'.repeat(width)} ${p.overall}%`;
	}).join('\n');

	let out = '# Agent Benchmark Trend\n\n';
	out += `Total runs: ${points.length}\n`;
	out += `Latest overall: ${points[points.length - 1].overall}%\n\n`;
	out += 'Overall trend:\n';
	out += `${bars}\n\n`;

	const latestCapabilities = points[points.length - 1].capabilities ?? {};
	out += 'Latest capability subscores:\n';
	out += capabilityMarkdown(latestCapabilities);

	const trendPath = path.join(RUNS_DIR, 'trend.md');
	fs.writeFileSync(trendPath, out, 'utf8');
	console.log(`Saved trend report to ${trendPath}`);
};

const runGate = (baselineName = 'main') => {
	const latestPath = getLatestResultsPath();
	const baselinePath = path.join(BASELINES_DIR, `${baselineName}.json`);
	if (!fs.existsSync(latestPath)) throw new Error('No latest results.json found. Run score first.');
	if (!fs.existsSync(baselinePath)) throw new Error(`Baseline "${baselineName}" not found at ${baselinePath}.`);

	const minOverall = Number.parseInt(process.env.AGENT_BENCH_MIN_SCORE ?? '80', 10);
	const maxOverallRegression = Number.parseInt(process.env.AGENT_BENCH_MAX_OVERALL_REGRESSION ?? '0', 10);
	const maxCapabilityRegression = Number.parseInt(process.env.AGENT_BENCH_MAX_CAPABILITY_REGRESSION ?? '3', 10);

	const latest = readJSON(latestPath);
	const baseline = readJSON(baselinePath);
	const overallDelta = latest.overall - baseline.overall;

	const errors = [];
	if (latest.overall < minOverall) {
		errors.push(`Overall score ${latest.overall}% is below minimum ${minOverall}%`);
	}
	if (overallDelta < -Math.abs(maxOverallRegression)) {
		errors.push(`Overall regression ${overallDelta}% exceeds allowed -${Math.abs(maxOverallRegression)}%`);
	}

	const latestCaps = latest.capabilities ?? {};
	const baselineCaps = baseline.capabilities ?? {};
	const allCaps = Array.from(new Set([...Object.keys(latestCaps), ...Object.keys(baselineCaps)]));
	for (const cap of allCaps) {
		if (typeof latestCaps[cap] !== 'number' || typeof baselineCaps[cap] !== 'number') continue;
		const delta = latestCaps[cap] - baselineCaps[cap];
		if (delta < -Math.abs(maxCapabilityRegression)) {
			errors.push(`Capability "${cap}" regressed by ${delta}% (allowed: -${Math.abs(maxCapabilityRegression)}%)`);
		}
	}

	if (errors.length) {
		console.error('Agent benchmark gate FAILED:');
		for (const err of errors) console.error(`- ${err}`);
		process.exit(1);
	}

	console.log('Agent benchmark gate PASSED.');
	console.log(`Overall: ${latest.overall}% (baseline ${baseline.overall}%, delta ${overallDelta >= 0 ? '+' : ''}${overallDelta}%)`);
};

const bootstrapCI = (baselineName = 'main') => {
	const latestPath = getLatestResultsPath();
	if (!fs.existsSync(latestPath)) {
		throw new Error('No latest results.json found. Run score first: node scripts/agent-bench/run-bench.mjs score all');
	}
	ensureDir(BASELINES_DIR);
	const baselinePath = path.join(BASELINES_DIR, `${baselineName}.json`);
	fs.copyFileSync(latestPath, baselinePath);
	console.log('CI bootstrap completed.');
	console.log(`- ensured latest results: ${latestPath}`);
	console.log(`- updated baseline: ${baselinePath}`);
	console.log('Commit these files to enable CI gate:');
	console.log('- scripts/agent-bench/runs/results.json');
	console.log(`- scripts/agent-bench/baselines/${baselineName}.json`);
};

const main = () => {
	const command = process.argv[2];
	const taskArg = process.argv[3] ?? 'all';

	if (!command || command === '--help' || command === '-h') {
		usage();
		process.exit(0);
	}

	if (command === 'init') {
		const selected = getTaskSelection(taskArg);
		initTasks(selected);
		return;
	}
	if (command === 'score') {
		const selected = getTaskSelection(taskArg);
		scoreTasks(selected);
		return;
	}
	if (command === 'set-baseline') {
		setBaseline(taskArg === 'all' ? 'main' : taskArg);
		return;
	}
	if (command === 'compare') {
		compareWithBaseline(taskArg === 'all' ? 'main' : taskArg);
		return;
	}
	if (command === 'trend') {
		generateTrendReport();
		return;
	}
	if (command === 'gate') {
		runGate(taskArg === 'all' ? 'main' : taskArg);
		return;
	}
	if (command === 'bootstrap-ci') {
		bootstrapCI(taskArg === 'all' ? 'main' : taskArg);
		return;
	}

	usage();
	process.exit(1);
};

main();

