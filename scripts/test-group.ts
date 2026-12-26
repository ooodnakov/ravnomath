import { readdirSync } from 'node:fs';

// New suites default to integration, so no test silently falls out of the two groups.
const unit = new Set([
  'audit-frontend-fixes', 'basic', 'chat-ui-helpers', 'diagram-dsl', 'exam-result-card',
  'config', 'exam-labels', 'platform-hosts', 'frontend-http', 'frontend-sync', 'geometry-models-tangents', 'interactive-blocks',
  'interactive-extensions', 'lesson-layout', 'math-engine', 'math-markdown-extensions',
  'onboarding', 'question-editor-model', 'svg-math-label', 'telegram-markdown-stream', 'ui-invariants',
]);

const [group, ...args] = process.argv.slice(2);
if (group !== 'unit' && group !== 'integration') throw new Error('Укажите unit или integration');
const files = readdirSync('tests', { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.test\.tsx?$/.test(name) && unit.has(name.replace(/\.test\.tsx?$/, '')) === (group === 'unit'))
  .map((name) => `./tests/${name.replaceAll('\\', '/')}`);
if (!files.length) throw new Error(`Нет тестов: ${group}`);
const result = Bun.spawnSync([process.execPath, 'test', ...files, ...args], { stdio: ['inherit', 'inherit', 'inherit'] });
process.exitCode = result.exitCode;
