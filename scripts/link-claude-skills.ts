// `.agents/skills` is the single source of truth for project skills; Claude Code discovers skills
// natively only under `.claude/skills`. A filesystem link makes them the same directory, so there
// is nothing to sync. Links do not survive `git clone`, so `prepare` recreates this one on every
// install. A junction is used on Windows because it needs no Developer Mode or elevation.

import { lstatSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const target = path.join(root, '.agents', 'skills');
const link = path.join(root, '.claude', 'skills');

try {
	if (lstatSync(link, { throwIfNoEntry: false })) process.exit(0);

	mkdirSync(path.dirname(link), { recursive: true });
	symlinkSync(target, link, 'junction');
	console.info('Linked .claude/skills -> .agents/skills');
} catch (cause) {
	// A missing link only degrades skill discovery; it must never fail an install.
	console.warn('Could not link .claude/skills to .agents/skills:', cause);
}
