import { describe, expect, it } from 'vitest';
import { gateWriteItem } from './billing';

describe('gateWriteItem (BUG-S7RS-01)', () => {
  const item = { id: 'import', label: 'Import open repairs', href: '/settings/import' };

  it('keeps the item and its link when the shop can write', () => {
    expect(gateWriteItem({ canWrite: true, tooltip: '' }, item)).toEqual(item);
  });

  it('disables the item and drops its link when read-only or offline', () => {
    const gated = gateWriteItem({ canWrite: false, reason: 'OFFLINE', tooltip: 'You are offline' }, item);
    expect(gated).toEqual({ id: 'import', label: 'Import open repairs', isDisabled: true, description: 'You are offline' });
    expect('href' in gated).toBe(false);
  });
});
