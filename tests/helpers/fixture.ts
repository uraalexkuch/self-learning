import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadGuide, type Guide } from '../../src/content/guide.js';

const here = dirname(fileURLToPath(import.meta.url));
/** A large imported-style course used only as test data; the app itself ships no course. */
export const FIXTURE_DIR = join(here, '..', 'fixtures', 'large-course');
export const UI_DIR = join(here, '..', '..', 'ui');
export const loadFixture = (): Guide => loadGuide(FIXTURE_DIR);
