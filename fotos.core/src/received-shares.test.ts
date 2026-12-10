import {describe, expect, it} from 'vitest';
import {
    listCertificateChainsFromShareIndexes,
    projectReceivedFotosShares,
    type ReceivedFotosShareProjectionDeps,
} from './received-shares.js';
import {
    createActiveFotosShareCertificate,
    createFotosShareCertificateChain,
    createFotosShareIndex,
    createRevokedFotosShareCertificate,
} from './share-model.js';

const ISSUER = 'a'.repeat(64);
const SUBJECT = 'b'.repeat(64);
const SCOPE = {kind: 'collection' as const, id: 'collection-1'};

describe('projectReceivedFotosShares', () => {
    it('collapses superseded unmaterialized active versions under a newer revocation', async () => {
        const olderActive = createActiveFotosShareCertificate({
            issuer: ISSUER as any,
            subject: SUBJECT as any,
            scope: SCOPE,
            issuedAt: '2026-12-01T18:00:00.000Z',
        });
        const newerRevoked = createRevokedFotosShareCertificate({
            issuer: ISSUER as any,
            subject: SUBJECT as any,
            scope: SCOPE,
            reason: 'Unshared by owner',
            revokedAt: '2026-12-01T18:05:00.000Z',
        });
        const olderChain = createFotosShareCertificateChain({
            issuer: ISSUER as any,
            subject: SUBJECT as any,
            scope: SCOPE,
            certificate: 'cert-active-hash' as any,
            signature: 'sig-active-hash' as any,
        });
        const newerChain = createFotosShareCertificateChain({
            issuer: ISSUER as any,
            subject: SUBJECT as any,
            scope: SCOPE,
            certificate: 'cert-revoked-hash' as any,
            signature: 'sig-revoked-hash' as any,
        });

        const deps: ReceivedFotosShareProjectionDeps = {
            listLatestCertificateChains: async () => [
                {hash: 'chain-active', idHash: 'chain-active', timestamp: 0},
                {hash: 'chain-revoked', idHash: 'chain-revoked', timestamp: 0},
            ],
            getCertificateChain: async hash => (hash === 'chain-active' ? olderChain : newerChain),
            getCertificate: async hash => (hash === 'cert-active-hash' ? olderActive : newerRevoked),
            getManifest: async () => {
                throw new Error('Manifest not materialized');
            },
            getEntry: async () => {
                throw new Error('Entry not materialized');
            },
            certificateIdHash: async () => 'stable-cert-id-hash',
            getCertificateSignature: async hash => ({
                $type$: 'Signature',
                data: hash === 'sig-active-hash' ? 'cert-active-hash' : 'cert-revoked-hash',
                issuer: ISSUER,
            }),
        };

        const verifiedSignatures: string[] = [];
        const scopes = await projectReceivedFotosShares(SUBJECT, async (_sig, sigHash) => {
            verifiedSignatures.push(String(sigHash));
            return true;
        }, deps);
        expect(scopes).toHaveLength(1);
        expect(verifiedSignatures).toEqual(['sig-revoked-hash']);
        expect(scopes[0]).toMatchObject({
            certificateIdHash: 'stable-cert-id-hash',
            status: 'revoked',
            verified: true,
            revocationReason: 'Unshared by owner',
        });
    });

    it('walks per-(issuer, subject) FotosShareIndex roots without reverse maps and rejects spoofed indexes', async () => {
        const OTHER_ISSUER = 'c'.repeat(64);
        const SPOOFED_ISSUER = 'd'.repeat(64);
        const indexes = new Map<string, ReturnType<typeof createFotosShareIndex> | null>([
            [ISSUER, createFotosShareIndex({
                issuer: ISSUER as any,
                subject: SUBJECT as any,
                chains: ['chain-1' as any, 'chain-2' as any],
            })],
            [OTHER_ISSUER, null],
            [SPOOFED_ISSUER, {
                ...createFotosShareIndex({
                    issuer: ISSUER as any,
                    subject: SUBJECT as any,
                    chains: ['spoofed-chain' as any],
                }),
            }],
            [SUBJECT, createFotosShareIndex({
                issuer: SUBJECT as any,
                subject: SUBJECT as any,
                chains: ['self-chain' as any, 'chain-1' as any],
            })],
        ]);

        const refs = await listCertificateChainsFromShareIndexes(SUBJECT, {
            listKnownIssuers: async () => [ISSUER, OTHER_ISSUER, SPOOFED_ISSUER],
            getShareIndex: async (issuer, subject) => {
                expect(subject).toBe(SUBJECT);
                return indexes.get(issuer) ?? null;
            },
        });

        expect(refs.map(ref => ref.hash).sort()).toEqual(['chain-1', 'chain-2', 'self-chain']);
    });

    it('preserves pre-upgrade certificate chains on disk when an issuer has no FotosShareIndex', async () => {
        const LEGACY_ISSUER = 'e'.repeat(64);
        const refs = await listCertificateChainsFromShareIndexes(SUBJECT, {
            listKnownIssuers: async () => [ISSUER, LEGACY_ISSUER],
            getShareIndex: async issuer => (
                issuer === ISSUER
                    ? createFotosShareIndex({
                        issuer: ISSUER as any,
                        subject: SUBJECT as any,
                        chains: ['indexed-chain' as any],
                    })
                    : null
            ),
            listLegacyCertificateChains: async subject => {
                expect(subject).toBe(SUBJECT);
                return ['legacy-chain-on-disk', 'indexed-chain'];
            },
        });

        expect(refs.map(ref => ref.hash).sort()).toEqual(['indexed-chain', 'legacy-chain-on-disk']);
    });
});
