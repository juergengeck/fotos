/**
 * FotosRecipes -- ONE.core recipe definitions for fotos.one federation.
 *
 * FotosEntry: versioned object representing the canonical/original media anchor.
 * Created by any instance during ingestion. Updated by any runtime to add
 * cross-platform metadata and references to derived artifacts.
 * Keyed by contentHash (isId) -- all instances converge on the same object.
 *
 * FotosManifest: singleton versioned object listing all FotosEntry refs.
 * Legacy id 'fotos' is retained; admitted native owners use 'fotos:<Person id>'.
 * IdAccess grants on this manifest gate who can sync photo metadata.
 */
import type {BLOB, CLOB, Person, Recipe, VersionNode} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {ProvenanceRecipes, type ProvenanceObservation} from '@refinio/provenance.core';
import {FotosAcquisitionRecipes} from './FotosAcquisitionRecipes.js';
import type {FotosAcquisitionClaim, FotosAcquisitionContext, FotosAcquisitionMethod, FotosAcquisitionPremise} from './FotosAcquisitionRecipes.js';
import {GalleryTrieRecipes} from './GalleryTrieRecipes.js';
import {FotosDeviceBookRecipes} from './FotosDeviceBookRecipes.js';
import {FotosMediaRecipes} from './FotosMediaRecipes.js';
import type {FotosMediaVariant} from './FotosMediaRecipes.js';

// ---------------------------------------------------------------------------
// TypeScript interfaces
// ---------------------------------------------------------------------------

export const FOTOS_MEDIA_SUBTYPES = [
    'live-photo', 'hdr', 'panorama', 'screenshot', 'depth', 'burst', 'cinematic', 'high-frame-rate',
] as const;
export type FotosMediaSubtype = typeof FOTOS_MEDIA_SUBTYPES[number];
export const MAX_FOTOS_ENTRY_TAGS = 64;
export const MAX_FOTOS_TAG_LENGTH = 80;

export interface FotosEntry {
    $type$: 'FotosEntry';
    $versionHash$?: SHA256Hash<VersionNode>;
    contentHash: string;
    streamId: string;
    mime: string;
    size: number;
    capturedAt?: string;
    updatedAt?: string;
    sourcePath?: string;
    folderPath?: string;
    exifDate?: string;
    exifCamera?: string;
    exifLens?: string;
    exifFocalLength?: string;
    exifAperture?: string;
    exifShutter?: string;
    exifIso?: number;
    exifGpsLat?: number;
    exifGpsLon?: number;
    exifGpsAlt?: number;
    exifWidth?: number;
    exifHeight?: number;
    orientation?: number;
    originalFilename?: string;
    duration?: number;
    favorite?: boolean;
    mediaSubtypes?: Set<FotosMediaSubtype>;
    thumb?: SHA256Hash<BLOB>;
    variants?: Set<SHA256Hash<FotosMediaVariant>>;
    acquisitionObservations?: Set<SHA256Hash<ProvenanceObservation>>;
    faceCount?: number;
    tags?: Set<string>;
}

export const FOTOS_AUTHENTICITY_SCHEME = 'fotos-authenticity-v1';

export interface FotosAuthenticityAttestation {
    $type$: 'FotosAuthenticityAttestation';
    $versionHash$?: SHA256Hash<VersionNode>;
    id: string;
    contentHash: string;
    signer: SHA256IdHash<Person>;
    signerPublicKey: string;
    signatureScheme: typeof FOTOS_AUTHENTICITY_SCHEME;
    signature: string;
    subscriptionCertificate?: SHA256Hash<any>;
}

export interface FotosManifest {
    $type$: 'FotosManifest';
    $versionHash$?: SHA256Hash<VersionNode>;
    id: string;
    entries: Set<SHA256Hash<FotosEntry>>;
    authenticityAttestations?: Set<SHA256Hash<FotosAuthenticityAttestation>>;
    collections?: Set<SHA256Hash<FotosCollection>>;
    albumBindings?: Set<SHA256Hash<FotosGalleryAlbumBinding>>;
}

/** A collection in one owner's gallery. Members refer to media identities. */
export interface FotosCollection {
    $type$: 'FotosCollection';
    $versionHash$?: SHA256Hash<VersionNode>;
    id: string;
    name: string;
    photoHashes: Set<string>;
}

/** One native album source bound to an independent gallery collection identity. */
export interface FotosGalleryAlbumBinding {
    $type$: 'FotosGalleryAlbumBinding';
    $versionHash$?: SHA256Hash<VersionNode>;
    id: string;
    collection: SHA256IdHash<FotosCollection>;
    name: string;
    photoHashes: Set<string>;
}

export type FotosShareScopeKind = 'gallery' | 'collection' | 'person';
export type FotosShareCertificateStatus = 'active' | 'revoked';

/** A scope-specific root whose versions define the photos currently shared. */
export interface FotosShareManifest {
    $type$: 'FotosShareManifest';
    id: string;
    issuer: SHA256IdHash<Person>;
    scopeKind: FotosShareScopeKind;
    scopeId: string;
    /** Optional human-readable gallery/collection title for recipient surfaces (e.g. Fire TV). */
    scopeName?: string;
    entries: Set<SHA256Hash<FotosEntry>>;
    /** Producer-written flat closure used by live CHUM root notifications. */
    snapshotObjects: Set<SHA256Hash<FotosEntry | FotosMediaVariant | ProvenanceObservation | FotosAcquisitionClaim | FotosAcquisitionMethod | FotosAcquisitionContext | FotosAcquisitionPremise>>;
    snapshotIds: Set<SHA256IdHash<Person | FotosEntry | FotosMediaVariant>>;
    snapshotBlobs?: Set<SHA256Hash<BLOB>>;
    snapshotClobs?: Set<SHA256Hash<CLOB>>;
    /** Parent-before-dependency order; CHUM reverses this before fetching. */
    snapshotOrder: string[];
}

/**
 * Signed lifecycle evidence for one issuer/recipient/scope relationship.
 * The certificate intentionally carries no reference to the share manifest: the
 * retained certificate delivery path must not make revoked photo roots reachable.
 */
export interface FotosShareCertificate {
    $type$: 'FotosShareCertificate';
    $version$: 'v1';
    id: string;
    issuer: SHA256IdHash<Person>;
    subject: SHA256IdHash<Person>;
    scopeKind: FotosShareScopeKind;
    scopeId: string;
    status: FotosShareCertificateStatus;
    issuedAt: string;
    revokedAt?: string;
    revocationReason?: string;
}

/**
 * Proof that the recipient knows the invitation PIN. Created by the recipient
 * after pairing and readable only by the sender (plus the prover), so the PIN
 * travels inside CHUM and never appears in the invite link. One object per
 * invitation token and prover; the sender verifies it against the PIN kept in
 * memory for the pending invitation and grants only on a match.
 */
export interface FotosSharePinProof {
    $type$: 'FotosSharePinProof';
    $version$: 'v1';
    id: string;
    token: string;
    sender: SHA256IdHash<Person>;
    prover: SHA256IdHash<Person>;
    pin: string;
    createdAt: string;
}

/**
 * Transfer root for one certificate version and its detached ONE signature.
 * Referenced from the per-(issuer, subject) FotosShareIndex so an
 * already-running CHUM session observes active, renewal, and revocation
 * transitions as one complete evidence graph.
 */
export interface FotosShareCertificateChain {
    $type$: 'FotosShareCertificateChain';
    $version$: 'v1';
    id: string;
    issuer: SHA256IdHash<Person>;
    subject: SHA256IdHash<Person>;
    scopeKind: FotosShareScopeKind;
    scopeId: string;
    certificate: SHA256Hash<FotosShareCertificate>;
    signature: SHA256Hash<any>;
}

/**
 * Deterministic per-(issuer, subject) DAG root enumerating the current
 * FotosShareCertificateChain for each scope shared by `issuer` with `subject`.
 * Access is granted once to this stable idHash for `[subject]` and retained
 * after revocations. Like FotosShareCertificate, the index carries no
 * reference to FotosShareManifest so revoked photo roots stay unreachable.
 */
export interface FotosShareIndex {
    $type$: 'FotosShareIndex';
    $version$: 'v1';
    id: string;
    issuer: SHA256IdHash<Person>;
    subject: SHA256IdHash<Person>;
    chains: Set<SHA256Hash<FotosShareCertificateChain>>;
}

declare module '@OneObjectInterfaces' {
    export interface OneIdObjectInterfaces {
        FotosEntry: Pick<FotosEntry, '$type$' | 'contentHash'>;
        FotosManifest: Pick<FotosManifest, '$type$' | 'id'>;
        FotosCollection: Pick<FotosCollection, '$type$' | 'id'>;
        FotosGalleryAlbumBinding: Pick<FotosGalleryAlbumBinding, '$type$' | 'id'>;
        FotosAuthenticityAttestation: Pick<FotosAuthenticityAttestation, '$type$' | 'id'>;
        FotosShareManifest: Pick<FotosShareManifest, '$type$' | 'id'>;
        FotosShareCertificate: Pick<FotosShareCertificate, '$type$' | 'id'>;
        FotosShareCertificateChain: Pick<FotosShareCertificateChain, '$type$' | 'id'>;
        FotosShareIndex: Pick<FotosShareIndex, '$type$' | 'id'>;
        FotosSharePinProof: Pick<FotosSharePinProof, '$type$' | 'id'>;
    }

    export interface OneVersionedObjectInterfaces {
        FotosEntry: FotosEntry;
        FotosManifest: FotosManifest;
        FotosCollection: FotosCollection;
        FotosGalleryAlbumBinding: FotosGalleryAlbumBinding;
        FotosAuthenticityAttestation: FotosAuthenticityAttestation;
        FotosShareManifest: FotosShareManifest;
        FotosShareCertificate: FotosShareCertificate;
        FotosShareCertificateChain: FotosShareCertificateChain;
        FotosShareIndex: FotosShareIndex;
        FotosSharePinProof: FotosSharePinProof;
    }
}

// ---------------------------------------------------------------------------
// Recipe definitions
// ---------------------------------------------------------------------------

export const FotosEntryRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosEntry',
    rule: [
        {itemprop: 'contentHash', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'streamId', itemtype: {type: 'string'}},
        {itemprop: 'mime', itemtype: {type: 'string'}},
        {itemprop: 'size', itemtype: {type: 'integer'}},
        {itemprop: 'capturedAt', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'updatedAt', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'sourcePath', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'folderPath', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'exifDate', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'exifCamera', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'exifLens', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'exifFocalLength', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'exifAperture', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'exifShutter', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'exifIso', optional: true, itemtype: {type: 'integer'}},
        {itemprop: 'exifGpsLat', optional: true, itemtype: {type: 'number'}},
        {itemprop: 'exifGpsLon', optional: true, itemtype: {type: 'number'}},
        {itemprop: 'exifGpsAlt', optional: true, itemtype: {type: 'number'}},
        {itemprop: 'exifWidth', optional: true, itemtype: {type: 'integer'}},
        {itemprop: 'exifHeight', optional: true, itemtype: {type: 'integer'}},
        {itemprop: 'orientation', optional: true, itemtype: {type: 'integer'}},
        {itemprop: 'originalFilename', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'duration', optional: true, itemtype: {type: 'number'}},
        {itemprop: 'favorite', optional: true, itemtype: {type: 'boolean'}},
        {itemprop: 'mediaSubtypes', optional: true, itemtype: {type: 'set', item: {type: 'string'}}},
        {itemprop: 'thumb', optional: true, itemtype: {type: 'referenceToBlob'}},
        {
            itemprop: 'variants',
            optional: true,
            itemtype: {
                type: 'set',
                item: {type: 'referenceToObj', allowedTypes: new Set(['FotosMediaVariant'])}
            }
        },
        {itemprop: 'acquisitionObservations', optional: true, itemtype: {type: 'set', item: {type: 'referenceToObj', allowedTypes: new Set(['ProvenanceObservation'])}}},
        {itemprop: 'faceCount', optional: true, itemtype: {type: 'integer'}},
        {itemprop: 'tags', optional: true, itemtype: {type: 'set', item: {type: 'string'}}}
    ]
};

export const FotosManifestRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosManifest',
    rule: [
        {
            itemprop: 'id',
            isId: true,
            itemtype: {type: 'string', regexp: /^fotos(?::[a-f0-9]{64})?$/}
        },
        {
            itemprop: 'entries',
            itemtype: {
                type: 'set',
                item: {type: 'referenceToObj', allowedTypes: new Set(['FotosEntry'])}
            }
        },
        {
            itemprop: 'authenticityAttestations',
            optional: true,
            itemtype: {
                type: 'set',
                item: {type: 'referenceToObj', allowedTypes: new Set(['FotosAuthenticityAttestation'])}
            }
        },
        {
            itemprop: 'collections',
            optional: true,
            itemtype: {
                type: 'set',
                item: {type: 'referenceToObj', allowedTypes: new Set(['FotosCollection'])}
            }
        },
        {
            itemprop: 'albumBindings',
            optional: true,
            itemtype: {
                type: 'set',
                item: {type: 'referenceToObj', allowedTypes: new Set(['FotosGalleryAlbumBinding'])}
            }
        }
    ]
};

export const FotosCollectionRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosCollection',
    rule: [
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'name', itemtype: {type: 'string'}},
        {itemprop: 'photoHashes', itemtype: {type: 'set', item: {type: 'string'}}}
    ]
};

export const FotosGalleryAlbumBindingRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosGalleryAlbumBinding',
    rule: [
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'collection', itemtype: {type: 'referenceToId', allowedTypes: new Set(['FotosCollection'])}},
        {itemprop: 'name', itemtype: {type: 'string'}},
        {itemprop: 'photoHashes', itemtype: {type: 'set', item: {type: 'string'}}}
    ]
};

export const FotosAuthenticityAttestationRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosAuthenticityAttestation',
    rule: [
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'contentHash', itemtype: {type: 'string'}},
        {itemprop: 'signer', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'signerPublicKey', itemtype: {type: 'string'}},
        {itemprop: 'signatureScheme', itemtype: {type: 'string'}},
        {itemprop: 'signature', itemtype: {type: 'string'}},
        {
            itemprop: 'subscriptionCertificate',
            optional: true,
            itemtype: {
                type: 'referenceToObj',
                allowedTypes: new Set(['SubscriptionCertificate']) as unknown as Set<'*'>,
            },
        },
    ],
};

export const FotosShareManifestRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosShareManifest',
    rule: [
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'issuer', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'scopeKind', itemtype: {type: 'string', regexp: /^(gallery|collection|person)$/}},
        {itemprop: 'scopeId', itemtype: {type: 'string'}},
        {itemprop: 'scopeName', optional: true, itemtype: {type: 'string'}},
        {
            itemprop: 'entries',
            itemtype: {
                type: 'set',
                item: {type: 'referenceToObj', allowedTypes: new Set(['FotosEntry'])},
            },
        },
        {
            itemprop: 'snapshotObjects',
            itemtype: {
                type: 'set',
                item: {
                    type: 'referenceToObj',
                    allowedTypes: new Set(['FotosEntry', 'FotosMediaVariant', 'ProvenanceObservation', 'FotosAcquisitionClaim', 'FotosAcquisitionMethod', 'FotosAcquisitionContext', 'FotosAcquisitionPremise']),
                },
            },
        },
        {
            itemprop: 'snapshotIds',
            itemtype: {
                type: 'set',
                item: {
                    type: 'referenceToId',
                    allowedTypes: new Set(['Person', 'FotosEntry', 'FotosMediaVariant']),
                },
            },
        },
        {
            itemprop: 'snapshotBlobs',
            optional: true,
            itemtype: {type: 'set', item: {type: 'referenceToBlob'}},
        },
        {
            itemprop: 'snapshotClobs',
            optional: true,
            itemtype: {type: 'set', item: {type: 'referenceToClob'}},
        },
        {
            itemprop: 'snapshotOrder',
            itemtype: {type: 'array', item: {type: 'string'}},
        },
    ],
};

export const FotosShareCertificateRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosShareCertificate',
    rule: [
        {itemprop: '$version$', itemtype: {type: 'string', regexp: /^v1$/}},
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'issuer', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'subject', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'scopeKind', itemtype: {type: 'string', regexp: /^(gallery|collection|person)$/}},
        {itemprop: 'scopeId', itemtype: {type: 'string'}},
        {itemprop: 'status', itemtype: {type: 'string', regexp: /^(active|revoked)$/}},
        {itemprop: 'issuedAt', itemtype: {type: 'string'}},
        {itemprop: 'revokedAt', optional: true, itemtype: {type: 'string'}},
        {itemprop: 'revocationReason', optional: true, itemtype: {type: 'string'}},
    ],
};

export const FotosShareCertificateChainRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosShareCertificateChain',
    rule: [
        {itemprop: '$version$', itemtype: {type: 'string', regexp: /^v1$/}},
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'issuer', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'subject', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'scopeKind', itemtype: {type: 'string', regexp: /^(gallery|collection|person)$/}},
        {itemprop: 'scopeId', itemtype: {type: 'string'}},
        {itemprop: 'certificate', itemtype: {type: 'referenceToObj', allowedTypes: new Set(['FotosShareCertificate'])}},
        {itemprop: 'signature', itemtype: {type: 'referenceToObj', allowedTypes: new Set(['Signature']) as any}},
    ],
};

export const FotosShareIndexRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosShareIndex',
    rule: [
        {itemprop: '$version$', itemtype: {type: 'string', regexp: /^v1$/}},
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'issuer', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'subject', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {
            itemprop: 'chains',
            itemtype: {
                type: 'set',
                item: {type: 'referenceToObj', allowedTypes: new Set(['FotosShareCertificateChain'])},
            },
        },
    ],
};

export const FotosSharePinProofRecipe: Recipe = {
    $type$: 'Recipe',
    name: 'FotosSharePinProof',
    rule: [
        {itemprop: '$version$', itemtype: {type: 'string', regexp: /^v1$/}},
        {itemprop: 'id', isId: true, itemtype: {type: 'string'}},
        {itemprop: 'token', itemtype: {type: 'string'}},
        {itemprop: 'sender', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'prover', itemtype: {type: 'referenceToId', allowedTypes: new Set(['Person'])}},
        {itemprop: 'pin', itemtype: {type: 'string', regexp: /^\d{4}$/}},
        {itemprop: 'createdAt', itemtype: {type: 'string'}},
    ],
};

export const FotosRecipes: Recipe[] = [
    FotosEntryRecipe,
    FotosManifestRecipe,
    FotosCollectionRecipe,
    FotosGalleryAlbumBindingRecipe,
    FotosAuthenticityAttestationRecipe,
    FotosShareManifestRecipe,
    FotosShareCertificateRecipe,
    FotosShareCertificateChainRecipe,
    FotosShareIndexRecipe,
    FotosSharePinProofRecipe,
    ...FotosMediaRecipes,
    ...FotosAcquisitionRecipes,
    ...ProvenanceRecipes,
    ...FotosDeviceBookRecipes,
    ...GalleryTrieRecipes,
];
