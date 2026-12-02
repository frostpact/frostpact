import { UserFacingError } from '../../core/errors.ts';
import { structureStrings } from './strings.ts';

export const COMMON_CATEGORY_KEYS: readonly string[] = ['community', 'diplomacy', 'leadership'];
export const ARCHIVE_LIMIT = 50;

export function normalizeTextChannelName(input: string): string {
  const name = input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  if (!name) throw new UserFacingError(structureStrings.invalidChannelName);
  return name;
}

export function normalizeVoiceChannelName(input: string): string {
  const name = input.trim().replace(/\s+/g, ' ').slice(0, 100);
  if (!name) throw new UserFacingError(structureStrings.invalidChannelName);
  return name;
}
