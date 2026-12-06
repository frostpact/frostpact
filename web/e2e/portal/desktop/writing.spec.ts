import { resetSeed } from '../fixtures';
import { describeWritingStories } from '../writingStories';

resetSeed();

// The writing help on a desktop (project portal-desktop); e2e/portal/writing.spec.ts runs the same stories on a phone.
describeWritingStories();
