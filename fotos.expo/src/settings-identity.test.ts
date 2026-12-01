import { describe, expect, it } from 'vitest';
import { resolveSettingsIdentitySummary } from './settings-identity';

describe('resolveSettingsIdentitySummary', () => {
  it('reads displayName from canonical glueIdentityRegistry and glueDisplayName', () => {
    const personId = '6d1c665260ee21f365229835fc8094e997e54abe558e32d017c52efacbdade64';
    const summary = resolveSettingsIdentitySummary(
      {
        publicationIdentity: personId,
        glueDisplayName: 'gecko@glue.one',
        glueConnectionBindings: { default: personId },
        glueIdentityRegistry: {
          [personId]: { displayName: 'gecko@glue.one', bio: '', avatarUrl: '' },
        },
        syncEnabled: true,
      },
      personId,
    );

    expect(summary).toEqual({
      title: 'gecko@glue.one',
      subtitle: 'ONE & glue.one identity',
      glueDisplayName: 'gecko@glue.one',
      hasGlueIdentity: true,
      glueSyncEnabled: true,
    });
  });

  it('shows ONE & glue.one identity when publicationIdentity is bound even without displayName', () => {
    const personId = '6d1c665260ee21f365229835fc8094e997e54abe558e32d017c52efacbdade64';
    const summary = resolveSettingsIdentitySummary(
      {
        publicationIdentity: personId,
        syncEnabled: true,
      },
      personId,
    );

    expect(summary).toEqual({
      title: 'Identity',
      subtitle: 'ONE & glue.one identity',
      glueDisplayName: null,
      hasGlueIdentity: true,
      glueSyncEnabled: true,
    });
  });

  it('shows Local ONE identity when no glue identity is configured', () => {
    const summary = resolveSettingsIdentitySummary({}, null);

    expect(summary).toEqual({
      title: 'Identity',
      subtitle: 'Local ONE identity',
      glueDisplayName: null,
      hasGlueIdentity: false,
      glueSyncEnabled: false,
    });
  });
});
