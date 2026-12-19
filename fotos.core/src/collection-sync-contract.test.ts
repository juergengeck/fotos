import {describe, expect, it} from 'vitest';
import {
    FOTOS_COLLECTION_SYNC_DOMAIN,
    applyBulkCollectionDemandPolicy,
    applyCollectionDemandToggle,
    buildFotosCollectionDemandId,
    buildFotosCollectionRuntimeDemand,
    buildFotosCollectionRuntimeSupply,
    buildFotosCollectionSupplyRuntimeId,
    extractFotosCollectionDemand,
    extractFotosCollectionSupply,
    isFotosScopeDemanded,
    reconcilePeerCollectionSyncState,
} from './collection-sync-contract.js';

const PEER_GECKO = 'a'.repeat(64);
const FIRE_TV = 'b'.repeat(64);

describe('fotos collection supply & demand contract', () => {
    it('round-trips RuntimeSupply and RuntimeDemand records deterministically', () => {
        const supplyRecord = buildFotosCollectionRuntimeSupply({
            supplierPersonId: PEER_GECKO,
            recipientPersonId: FIRE_TV,
            runtimeKind: 'fotos.expo',
            platform: 'ios',
            collections: [
                {scopeKind: 'collection', scopeId: 'col-summer', name: 'Summer 2026', photoCount: 42, approved: true},
                {scopeKind: 'collection', scopeId: 'col-alps', name: 'Alps', photoCount: 18, approved: false},
            ],
            now: 1700000000000,
        });
        expect(supplyRecord.domain).toBe(FOTOS_COLLECTION_SYNC_DOMAIN);
        expect(supplyRecord.runtimeInstanceId).toBe(buildFotosCollectionSupplyRuntimeId(FIRE_TV));
        const parsedSupply = extractFotosCollectionSupply(supplyRecord);
        expect(parsedSupply?.collections.map(c => ({id: c.scopeId, name: c.name, approved: c.approved}))).toEqual([
            {id: 'col-alps', name: 'Alps', approved: false},
            {id: 'col-summer', name: 'Summer 2026', approved: true},
        ]);

        const demandRecord = buildFotosCollectionRuntimeDemand({
            demanderPersonId: FIRE_TV,
            supplierPersonId: PEER_GECKO,
            defaultPolicy: 'all-approved',
            entries: [
                {scopeKind: 'collection', scopeId: 'col-summer', name: 'Summer 2026', mode: 'pause'},
                {scopeKind: 'collection', scopeId: 'col-alps', name: 'Alps', mode: 'request'},
            ],
            now: 1700000001000,
        });
        expect(demandRecord.demandId).toBe(buildFotosCollectionDemandId(PEER_GECKO));
        const parsedDemand = extractFotosCollectionDemand(demandRecord);
        expect(parsedDemand).toMatchObject({
            supplierPersonId: PEER_GECKO,
            defaultPolicy: 'all-approved',
        });
        expect(isFotosScopeDemanded(parsedDemand, {kind: 'collection', id: 'col-summer'})).toBe(false);
        expect(isFotosScopeDemanded(parsedDemand, {kind: 'collection', id: 'col-other'})).toBe(true);
    });

    it('reconciles verified scopes, peer supply, and TV demand fail-closed', () => {
        const supply = extractFotosCollectionSupply(buildFotosCollectionRuntimeSupply({
            supplierPersonId: PEER_GECKO,
            recipientPersonId: FIRE_TV,
            runtimeKind: 'fotos.expo',
            platform: 'ios',
            collections: [
                {scopeKind: 'collection', scopeId: 'c1', name: 'Living Room', photoCount: 20, approved: true},
                {scopeKind: 'collection', scopeId: 'c2', name: 'Winter', photoCount: 12, approved: true},
                // Even if supply claims approved: true, without a verified active cert it stays unapproved!
                {scopeKind: 'collection', scopeId: 'c3', name: 'Unverified Claim', photoCount: 8, approved: true},
                {scopeKind: 'collection', scopeId: 'c4', name: 'Alps', photoCount: 30, approved: false},
            ],
        }));
        const demand = extractFotosCollectionDemand(buildFotosCollectionRuntimeDemand({
            demanderPersonId: FIRE_TV,
            supplierPersonId: PEER_GECKO,
            defaultPolicy: 'all-approved',
            entries: [
                {scopeKind: 'collection', scopeId: 'c2', mode: 'pause'},
                {scopeKind: 'collection', scopeId: 'c4', mode: 'request'},
            ],
        }));

        const items = reconcilePeerCollectionSyncState({
            peerId: PEER_GECKO,
            scopes: [
                {certificateIdHash: 'cert-1', issuer: PEER_GECKO, scope: {kind: 'collection', id: 'c1'}, scopeName: 'Living Room', status: 'active', verified: true, photoCount: 20, entries: []},
                {certificateIdHash: 'cert-2', issuer: PEER_GECKO, scope: {kind: 'collection', id: 'c2'}, scopeName: 'Winter', status: 'active', verified: true, photoCount: 12, entries: []},
                {certificateIdHash: 'cert-3', issuer: PEER_GECKO, scope: {kind: 'collection', id: 'c3'}, status: 'revoked', verified: true, photoCount: null, entries: []},
            ],
            supply,
            demand,
            resolveGalleryId: scope => `shared:${scope.certificateIdHash}`,
        });

        expect(items.map(i => ({id: i.scopeId, auth: i.authorization, state: i.demandState, galleryId: i.galleryId}))).toEqual([
            {id: 'c1', auth: 'approved', state: 'syncing', galleryId: 'shared:cert-1'},
            {id: 'c2', auth: 'approved', state: 'paused', galleryId: 'shared:cert-2'},
            {id: 'c4', auth: 'unapproved', state: 'requested', galleryId: undefined},
            {id: 'c3', auth: 'revoked', state: 'available', galleryId: undefined},
        ]);
    });

    it('toggles approved sync/pause, unapproved request/cancel, and bulk policies while preserving requests', () => {
        const afterPause = applyCollectionDemandToggle(null, {
            supplierPersonId: PEER_GECKO,
            item: {scopeKind: 'collection', scopeId: 'c1', name: 'Summer', authorization: 'approved', demandState: 'syncing'},
        });
        expect(isFotosScopeDemanded(afterPause, {kind: 'collection', id: 'c1'})).toBe(false);

        const afterRequest = applyCollectionDemandToggle(afterPause, {
            supplierPersonId: PEER_GECKO,
            item: {scopeKind: 'collection', scopeId: 'c4', name: 'Alps', authorization: 'unapproved', demandState: 'available'},
        });
        expect(afterRequest.entries.find(e => e.scopeId === 'c4')?.mode).toBe('request');

        const afterPauseAll = applyBulkCollectionDemandPolicy(afterRequest, {
            supplierPersonId: PEER_GECKO,
            action: 'pause-all',
        });
        expect(afterPauseAll.defaultPolicy).toBe('selected');
        expect(isFotosScopeDemanded(afterPauseAll, {kind: 'collection', id: 'c1'})).toBe(false);
        expect(afterPauseAll.entries.find(e => e.scopeId === 'c4')?.mode).toBe('request');

        const afterSyncAll = applyBulkCollectionDemandPolicy(afterPauseAll, {
            supplierPersonId: PEER_GECKO,
            action: 'sync-all',
        });
        expect(afterSyncAll.defaultPolicy).toBe('all-approved');
        expect(isFotosScopeDemanded(afterSyncAll, {kind: 'collection', id: 'c1'})).toBe(true);
        expect(afterSyncAll.entries.find(e => e.scopeId === 'c4')?.mode).toBe('request');
    });
});
