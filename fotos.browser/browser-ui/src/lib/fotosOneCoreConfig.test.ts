import { describe, expect, it } from 'vitest';

import {
  FotosOneCoreRecipes,
  FotosReverseMaps,
  mergeReverseMapDefinitions,
} from './fotosOneCoreConfig';

describe('Fotos ONE.core runtime configuration', () => {
  it('registers the connection projection recipes used by pairing', () => {
    const recipeNames = new Set(FotosOneCoreRecipes.map(recipe => recipe.name));

    expect(recipeNames).toContain('IomRouteObservation');
    expect(recipeNames).toContain('CurrentInstanceConnection');
    expect(recipeNames).toContain('PersonalTrustState');
    expect(recipeNames).toContain('OwnerCredentialTrustProjection');
  });

  it('registers the glue authority recipes used after reboot with a persisted identity', () => {
    const recipeNames = new Set(FotosOneCoreRecipes.map(recipe => recipe.name));

    expect(recipeNames).toContain('GlueAuthorityCertificate');
    expect(recipeNames).toContain('GlueInstanceAuthorization');
  });

  it('registers RuntimeSupply and RuntimeDemand recipes for peer capability matching', () => {
    const recipeNames = new Set(FotosOneCoreRecipes.map(recipe => recipe.name));

    expect(recipeNames).toContain('RuntimeSupply');
    expect(recipeNames).toContain('RuntimeDemand');
  });

  it('keeps every property when reverse-map packages overlap', () => {
    const merged = mergeReverseMapDefinitions(
      new Map([['SharedType', new Set(['subject'])]]),
      new Map([['SharedType', new Set(['issuer'])]]),
    );

    expect([...merged.get('SharedType') ?? []].sort()).toEqual(['issuer', 'subject']);
    expect(new Set(FotosOneCoreRecipes.map(recipe => recipe.name))).toContain('FotosShareIndex');
    expect(FotosReverseMaps.has('FotosShareCertificate')).toBe(false);
    expect(FotosReverseMaps.has('FotosShareCertificateChain')).toBe(false);
    expect(FotosReverseMaps.has('FotosSharePinProof')).toBe(false);
  });
});
