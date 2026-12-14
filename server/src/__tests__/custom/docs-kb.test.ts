import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  GENERATED_FILE,
  collectDocsKb,
  listDocsKbFiles,
  renderGeneratedFile,
} from '../../scripts/gen-copilot-docs-kb.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

// `docs/en/auth/03-user-key-storage-design.md` proposes these modules; none of
// them exists yet, so a dead path there is the design, not drift.
const PROPOSED_MODULES = new Set([
  'server/src/services/user-provider-keys.ts',
  'server/src/services/user-key-envelopes.ts',
  'server/src/services/credential-access.ts',
  'server/src/services/credential-audit.ts',
  'server/src/middleware/credential-scope.ts',
]);

// Repo paths the Copilot may quote, with an optional `:line[-line]` / `#Lline`.
const PATH_RE =
  /(?<![\w./@-])((?:server|client|cli|shared|scripts|desktop)\/[A-Za-z0-9_.@/-]+?\.(?:tsx|ts|json|mjs|cjs|js|snap|sql|css|md))(?::(\d+)(?:-(\d+))?|#L(\d+))?(?![\w.])/g;

/** Root-relative first, then relative to the doc (markdown links like `cli/OVERVIEW.md`). */
function resolveTarget(target: string, docRel: string): string | null {
  const atRoot = path.join(REPO_ROOT, target);
  if (fs.existsSync(atRoot)) return atRoot;
  const relative = path.join(REPO_ROOT, path.dirname(docRel), target);
  return fs.existsSync(relative) ? relative : null;
}

describe('docs knowledge base', () => {
  it('matches the committed docs.generated.ts', () => {
    expect(fs.readFileSync(GENERATED_FILE, 'utf8')).toBe(renderGeneratedFile(collectDocsKb()));
  });

  it('only references repo paths that exist, with lines inside them', () => {
    const problems: string[] = [];
    for (const file of listDocsKbFiles()) {
      const docRel = `docs/${file}`;
      const lines = fs.readFileSync(path.join(REPO_ROOT, docRel), 'utf8').split('\n');
      lines.forEach((line, i) => {
        for (const match of line.matchAll(PATH_RE)) {
          const target = match[1]!;
          if (PROPOSED_MODULES.has(target)) continue;
          // Build output, not a tracked file.
          if (target.startsWith('server/dist/')) continue;
          const resolved = resolveTarget(target, docRel);
          if (!resolved) {
            problems.push(`${docRel}:${i + 1} → ${target} (missing)`);
            continue;
          }
          if (!/\.(?:tsx?|js|mjs|cjs|md)$/.test(target)) continue;
          const total = fs.readFileSync(resolved, 'utf8').split('\n').length;
          const from = Number(match[2] ?? match[4] ?? 0);
          const to = Number(match[3] ?? 0);
          if (from > total || to > total) {
            problems.push(`${docRel}:${i + 1} → ${target}:${match[2]} (file has ${total} lines)`);
          }
        }
      });
    }
    expect(problems).toEqual([]);
  });
});
