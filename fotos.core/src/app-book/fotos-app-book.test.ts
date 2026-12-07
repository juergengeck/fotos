import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {validateAppBookCatalog} from '@refinio/source.core/app-book';
import {
  FOTOS_APP_BOOK_DOCUMENTS,
  FOTOS_APP_BOOK_CATALOG,
  FOTOS_APP_BOOK_JOURNEYS,
  FOTOS_APP_BOOK_NAME,
  FOTOS_APP_BOOK_PROJECTION_ID,
  FOTOS_APP_BOOK_TITLE,
  FOTOS_APP_FLOW_DOCUMENT,
  FOTOS_APP_FLOWS,
} from './fotos-app-book-catalog.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const fotosRepoRoot = path.resolve(testDir, '..', '..', '..');
const oneRepoRoot = path.resolve(fotosRepoRoot, '..', 'one');

function resolveSourceRef(ref: string): string | null {
  if (ref.startsWith('repo://fotos/')) {
    return path.join(fotosRepoRoot, ref.slice('repo://fotos/'.length));
  }
  if (ref.startsWith('repo://one/')) {
    return path.join(oneRepoRoot, ref.slice('repo://one/'.length));
  }
  return null;
}

describe('Fotos App Book catalog', () => {
  it('publishes the retained product flows through the native platform catalog', () => {
    expect(() => validateAppBookCatalog(FOTOS_APP_BOOK_CATALOG)).not.toThrow();
    expect(FOTOS_APP_BOOK_CATALOG.book.name).toBe(FOTOS_APP_BOOK_NAME);
    expect(FOTOS_APP_BOOK_CATALOG.journeys).toBe(FOTOS_APP_BOOK_JOURNEYS);
    expect(FOTOS_APP_BOOK_CATALOG.documents.map(document => document.name))
      .toEqual(FOTOS_APP_BOOK_DOCUMENTS.map(document => document.name));
    expect(FOTOS_APP_BOOK_CATALOG.flowBindings.map(binding => binding.flowId))
      .toEqual(FOTOS_APP_FLOWS.map(flow => flow.id));
    expect(FOTOS_APP_BOOK_CATALOG.journeys.some(journey => journey.id.includes('spatial'))).toBe(false);

    const manifest = JSON.parse(fs.readFileSync(path.join(fotosRepoRoot, 'fotos.core/package.json'), 'utf8'));
    expect(manifest.appBook).toEqual({
      name: FOTOS_APP_BOOK_NAME,
      module: manifest.exports['./app-book'].import,
    });
    expect(manifest.devDependencies['@refinio/source.core']).toBe('workspace:*');
    expect(manifest.dependencies['@refinio/source.core']).toBeUndefined();
  });

  it('retains runnable producer evidence with resolvable source references', () => {
    for (const binding of FOTOS_APP_BOOK_CATALOG.flowBindings) {
      for (const evidence of binding.evidence) {
        expect(evidence.command.trim()).not.toBe('');
        expect(fs.existsSync(path.join(fotosRepoRoot, evidence.cwd))).toBe(true);
        for (const ref of evidence.sourceRefs) {
          expect(fs.existsSync(resolveSourceRef(ref)!)).toBe(true);
        }
      }
    }
  });

  it('exposes canonical book identity and unique chapter documents', () => {
    expect(FOTOS_APP_BOOK_NAME).toBe('fotos');
    expect(FOTOS_APP_BOOK_TITLE).toBe('Fotos');
    expect(FOTOS_APP_BOOK_PROJECTION_ID).toBe('book-projection:app:fotos');

    const names = FOTOS_APP_BOOK_DOCUMENTS.map(doc => doc.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain(FOTOS_APP_FLOW_DOCUMENT.name);
    for (const doc of FOTOS_APP_BOOK_DOCUMENTS) {
      expect(doc.title.trim().length).toBeGreaterThan(0);
      expect(doc.body.trim().length).toBeGreaterThan(100);
    }
  });

  it('defines both app and triggered flows with complete contracts and valid budgets', () => {
    expect(FOTOS_APP_BOOK_JOURNEYS).toBe(FOTOS_APP_FLOWS);
    const appFlows = FOTOS_APP_FLOWS.filter(flow => flow.kind === 'app');
    const triggeredFlows = FOTOS_APP_FLOWS.filter(flow => flow.kind === 'triggered');
    expect(appFlows.length).toBeGreaterThanOrEqual(7);
    expect(triggeredFlows.length).toBeGreaterThanOrEqual(7);

    const ids = FOTOS_APP_FLOWS.map(flow => flow.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const flow of FOTOS_APP_FLOWS) {
      expect(flow.title.trim().length).toBeGreaterThan(0);
      expect(flow.purpose.trim().length).toBeGreaterThan(0);
      expect(flow.surfaces.length).toBeGreaterThan(0);
      expect(flow.steps.length).toBeGreaterThan(0);
      expect(flow.outputContracts.length).toBeGreaterThan(0);
      expect(flow.verificationChecks.length).toBeGreaterThan(0);
      expect(flow.sourceRefs.length).toBeGreaterThan(0);
      expect(flow.latencyBudgetMs.target).toBeGreaterThan(0);
      expect(flow.latencyBudgetMs.hardCeiling).toBeGreaterThanOrEqual(flow.latencyBudgetMs.target);
      expect(flow.latencyBudgetMs.metric.trim().length).toBeGreaterThan(0);
    }
  });

  it('maintains symmetric triggers and triggeredBy edges across the flow graph', () => {
    const byId = new Map(FOTOS_APP_FLOWS.map(flow => [flow.id, flow]));

    for (const flow of FOTOS_APP_FLOWS) {
      for (const targetId of flow.triggers) {
        const target = byId.get(targetId);
        expect(target, `${flow.id} triggers unknown flow ${targetId}`).toBeDefined();
        expect(
          target?.triggeredBy,
          `${targetId}.triggeredBy should include ${flow.id}`,
        ).toContain(flow.id);
      }
      for (const sourceId of flow.triggeredBy) {
        const source = byId.get(sourceId);
        expect(source, `${flow.id} triggeredBy unknown flow ${sourceId}`).toBeDefined();
        expect(
          source?.triggers,
          `${sourceId}.triggers should include ${flow.id}`,
        ).toContain(flow.id);
      }
    }
  });

  it('references existing source files for every flow', () => {
    for (const flow of FOTOS_APP_FLOWS) {
      for (const ref of flow.sourceRefs) {
        const resolved = resolveSourceRef(ref);
        expect(resolved, `Unsupported sourceRef scheme: ${ref}`).not.toBeNull();
        expect(
          fs.existsSync(resolved!),
          `Missing sourceRef for ${flow.id}: ${ref} (${resolved})`,
        ).toBe(true);
      }
    }
  });
});
