#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const run = (command, args, opts = {}) => {
	const res = spawnSync(command, args, {
		stdio: 'inherit',
		shell: process.platform === 'win32',
		...opts,
	});
	if (res.status !== 0) {
		process.exit(res.status ?? 1);
	}
};

const runBackgroundService = (scriptName) => {
	console.log(`\n[converge:one-app] starting ${scriptName}...`);
	run('npm', ['run', scriptName]);
};

const startApp = () => {
	console.log('\n[converge:one-app] launching convergeIDE...');
	if (process.platform === 'win32') {
		run('scripts\\code.bat', []);
		return;
	}
	run('./scripts/code.sh', []);
};

const main = () => {
	console.log('[converge:one-app] booting services');
	// Main watchers + React watcher; both are daemonized through existing *d scripts.
	runBackgroundService('watchd');
	runBackgroundService('watchreactd');
	startApp();
};

main();

