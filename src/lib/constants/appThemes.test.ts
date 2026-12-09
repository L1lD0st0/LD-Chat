import { describe, expect, it } from 'vitest';
import { APP_THEMES } from './appThemes';

const REQUIRED = [
  '--veil-brand', '--veil-bg-void', '--veil-bg-base', '--veil-bg-elevated',
  '--veil-bg-surface', '--veil-bg-overlay', '--veil-text-primary',
  '--veil-text-secondary', '--veil-text-muted', '--veil-border',
  '--veil-border-subtle', '--veil-sidebar-bg', '--veil-channel-bg',
  '--veil-channel-hover', '--veil-channel-active',
];

describe('app themes', () => {
  it('has exactly 20 unique themes', () => {
    expect(APP_THEMES).toHaveLength(20);
    expect(new Set(APP_THEMES.map((t) => t.id)).size).toBe(20);
  });

  it('new catalog themes define complete tokens', () => {
    const added = APP_THEMES.filter((t) => t.tokens);
    expect(added).toHaveLength(10);
    for (const theme of added) {
      for (const token of REQUIRED) expect(theme.tokens, theme.id).toHaveProperty(token);
    }
  });
});
