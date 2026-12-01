import {
  getGlueBindingPersonId,
  getGlueBoundIdentityProfile,
} from '@glueone/glue.core';

export interface SettingsIdentitySummary {
  title: string;
  subtitle: 'ONE & glue.one identity' | 'Local ONE identity';
  glueDisplayName: string | null;
  hasGlueIdentity: boolean;
  glueSyncEnabled: boolean;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveSettingsIdentitySummary(
  glueSection: Record<string, unknown>,
  publicationIdentity: string | null | undefined,
): SettingsIdentitySummary {
  const boundPersonId = getGlueBindingPersonId(glueSection);
  const boundProfile = getGlueBoundIdentityProfile(glueSection);
  const glueDisplayName =
    asNonEmptyString(boundProfile?.displayName) ??
    asNonEmptyString(glueSection.glueDisplayName) ??
    asNonEmptyString(glueSection.displayName);
  const hasGlueIdentity = Boolean(
    glueDisplayName || boundPersonId || asNonEmptyString(publicationIdentity),
  );

  return {
    title: glueDisplayName ?? 'Identity',
    subtitle: hasGlueIdentity ? 'ONE & glue.one identity' : 'Local ONE identity',
    glueDisplayName,
    hasGlueIdentity,
    glueSyncEnabled: glueSection.syncEnabled === true,
  };
}
