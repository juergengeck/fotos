export type {
    BBox,
    FaceDetection,
    FaceResult,
    FaceAnalysisResult,
    ImagePixels,
    ImageProcessor,
    OnnxSession,
    OnnxTensor,
    OnnxRuntime,
    FacePlatform,
} from './types.js';

export type {FaceClusterInfo, FaceExportData} from './faces.js';
export type {
    GallerySurface,
    GallerySurfaceRole,
    GallerySourceKind,
    GalleryIntakeMode,
    FaceEnrichmentMode,
    GallerySurfaceProfile,
    GallerySourceCapabilities,
    GalleryIntakePlan,
} from './gallery-intake.js';
export type {
    GalleryTrieSlot,
    GalleryBrowseSlot,
    GalleryProjectionSlot,
    GalleryIndexEntry,
    GalleryTimelineDay,
    GalleryFacetCount,
} from './gallery-trie.js';
export type {
    FotosStream,
    FotosCatalogEntry,
    FotosCatalogExif,
    FotosCatalog,
    FotosCatalogV1,
    FotosCatalogV2,
    FotosCatalogConfig,
    FotosCatalogFilter,
} from './fotos-catalog.js';
export type {FotosCatalogTrieSnapshot} from './fotos-catalog-trie.js';
export type {FotosBundleManifest} from './fotos-bundle.js';
export type {
    FotosServiceMethod,
    FotosServiceChannel,
    FotosManagedMode,
    FotosServiceManagedMode,
    FotosIngestState,
    FotosBinaryResourceKind,
    FotosServiceFaceData,
    FotosFolderMetadata,
    FotosServiceEntry,
    FotosDecodedFaceData,
    FotosIngestStatus,
    FotosServiceStatusData,
    FotosServiceBrowseParams,
    FotosServiceBrowseData,
    FotosServiceFoldersParams,
    FotosServiceFoldersData,
    FotosServiceUpdateMetadataParams,
    FotosServiceUpdateMetadataData,
    FotosServiceSuccess,
    FotosServiceFailure,
    FotosServiceResult,
    FotosServiceParamsByMethod,
    FotosServiceDataByMethod,
    FotosServiceResultByMethod,
    FotosServiceTransport,
} from './service-contract.js';

export {
    DET_INPUT_SIZE,
    REC_INPUT_SIZE,
    EMBEDDING_DIM,
    setPlatform,
    initFaceDetectionModel,
    initFaceRecognitionModel,
    initFaceModels,
    disposeFaceModels,
    detectFaces,
    computeEmbedding,
    analyzeImage,
    iou,
    nms,
    facesToDataAttrs,
    dataAttrsToFaces,
    dataAttrsToFaceExport,
    hwcToCHW_det,
    hwcToCHW_rec,
} from './faces.js';
export {
    FACE_DETECTION_MODEL_ID,
    FACE_EMBEDDING_MODEL_ID,
    SEMANTIC_EMBEDDING_MODEL_ID,
    SIMILARITY_THRESHOLDS,
    cosineSimilarity,
    embeddingAt,
    faceEmbeddingRows,
    l2Normalize,
    rankBySimilarity,
} from './similarity.js';
export type {FaceRow, SimilarityCandidate, SimilarityMatch} from './similarity.js';
export {
    FOTOS_EMBEDDING_SET_MIME,
    decodeEmbeddingSet,
    embeddingSetCount,
    encodeEmbeddingSet,
} from './embedding-set.js';
export type {EmbeddingSet} from './embedding-set.js';
export {
    getGallerySurfaceProfile,
    getGallerySourceCapabilities,
    planGalleryIntake,
} from './gallery-intake.js';
export {
    FOTOS_SERVICE_METHODS,
    isFotosServiceMethod,
    isFotosServiceChannel,
    toFotosServiceChannel,
    parseFotosServiceChannel,
    normalizeFotosServiceManagedMode,
    decodeFotosServiceFaceData,
    buildFotosBinaryUrl,
    invokeFotosService,
} from './service-contract.js';
export {GalleryTrieManager} from './gallery-trie.js';
export {
    isJpeg,
    stripJpegMetadata,
    normalizeImageBytesForContentHash,
    matchesImageContentHash,
} from './content-hash.js';
export {
    DEFAULT_FOTOS_CONFIG,
    filterFotosCatalogEntries,
    listFotosTags,
    listFotosPeople,
    listFotosFaceGroups,
} from './fotos-catalog.js';
export {FotosCatalogTrie} from './fotos-catalog-trie.js';
export {getOwnedFotosManifestId} from './owned-fotos-manifest.js';
export {
    buildFotosAlbumCollectionId, createFotosAlbumCollection, isFotosAlbumCollectionFromLibrary,
    createFotosManualCollection, isFotosManualCollectionForOwner,
    MAX_FOTOS_COLLECTION_MEMBERS,
} from './fotos-collection.js';
export {
    FOTOS_MEDIA_SUBTYPES, MAX_FOTOS_ENTRY_TAGS, MAX_FOTOS_TAG_LENGTH, type FotosCollection, type FotosMediaSubtype,
} from './recipes/FotosRecipes.js';
export {FOTOS_BUNDLE_MANIFEST, createFotosBundleManifest} from './fotos-bundle.js';
export {
    makeFotosDeviceBookId,
    buildFotosDeviceBookTitle,
    createFotosDeviceBook,
    updateFotosDeviceBookContent,
    getFotosDeviceBookIdHash,
    readFotosDeviceBook,
    ensureFotosDeviceBook,
    appendFotosDeviceBookContent,
} from './fotos-device-book.js';
export type {
    CreateFotosDeviceBookParams,
    UpdateFotosDeviceBookContentParams,
    FotosDeviceBookPersistenceDeps,
    EnsureFotosDeviceBookParams,
    AppendFotosDeviceBookContentParams,
} from './fotos-device-book.js';
export {
    buildFotosMediaLocatorId,
    createFotosMediaLocator,
    createFotosMediaVariant,
} from './media-model.js';
export type {
    BuildFotosMediaLocatorIdParams,
    CreateFotosMediaLocatorParams,
    CreateFotosMediaVariantParams,
} from './media-model.js';

export {
    FOTOS_THUMBNAIL_MAX_EDGE,
    FOTOS_THUMBNAIL_MAX_BYTES,
    FOTOS_PREVIEW_MAX_EDGE,
    FOTOS_PREVIEW_MAX_BYTES,
    readFotosThumbnailDimensions,
    readFotosPreviewDimensions,
} from './fotos-file-system.js';
export {FaceClusterDimension} from './FaceClusterDimension.js';
export type {FaceCluster, ClusterMember, ClusterMatch} from './FaceClusterDimension.js';

export {
    FOTOS_AUTHENTICITY_SCHEME,
    FotosRecipes,
    FotosEntryRecipe,
    FotosManifestRecipe,
    FotosAuthenticityAttestationRecipe,
    FotosShareManifestRecipe,
    FotosShareCertificateRecipe,
    FotosShareCertificateChainRecipe,
    FotosShareIndexRecipe,
    FotosSharePinProofRecipe,
} from './recipes/FotosRecipes.js';
export {
    FOTOS_SHARE_PIN_MAX_ATTEMPTS,
    buildFotosSharePinProofId,
    createFotosSharePinProof,
    isFotosSharePinFormat,
    verifyFotosSharePinProof,
} from './share-pin-proof.js';
export {
    buildFotosShareManifestId,
    buildFotosShareCertificateId,
    buildFotosShareCertificateChainId,
    buildFotosShareIndexId,
    createFotosShareCertificateChain,
    createFotosShareIndex,
    createFotosShareManifest,
    createActiveFotosShareCertificate,
    createRevokedFotosShareCertificate,
    isActiveFotosShareCertificate,
} from './share-model.js';
export type {FotosShareScope, FotosShareSnapshotChild} from './share-model.js';
export {
    FOTOS_COLLECTION_SYNC_DOMAIN,
    FOTOS_COLLECTION_SUPPLY_KEYWORD,
    FOTOS_COLLECTION_SYNC_CONTEXT,
    FOTOS_COLLECTION_SYNC_VERSION,
    buildFotosCollectionScopeKey,
    buildFotosCollectionSupplyRuntimeId,
    buildFotosCollectionDemandId,
    buildFotosCollectionRuntimeSupply,
    extractFotosCollectionSupply,
    buildFotosCollectionRuntimeDemand,
    extractFotosCollectionDemand,
    isFotosScopeDemanded,
    reconcilePeerCollectionSyncState,
    applyCollectionDemandToggle,
    applyBulkCollectionDemandPolicy,
} from './collection-sync-contract.js';
export {
    FOTOS_LIVE_STREAM_SYNC_DOMAIN,
    FOTOS_LIVE_STREAM_SUPPLY_KEYWORD,
    FOTOS_LIVE_STREAM_SYNC_CONTEXT,
    FOTOS_LIVE_STREAM_SYNC_VERSION,
    normalizeLiveAudienceFilter,
    normalizeLiveFeedVisibility,
    buildFotosLiveStreamSupplyRuntimeId,
    buildFotosLiveStreamDemandId,
    buildFotosLiveSupplyFeedId,
    parseFotosLiveSupplyFeedId,
    matchesLiveStreamAudience,
    matchesLiveStreamVisibility,
    buildFotosLiveStreamRuntimeSupply,
    extractFotosLiveStreamSupply,
    buildFotosLiveStreamRuntimeDemand,
    extractFotosLiveStreamDemand,
    applyLiveStreamWatchToggle,
    reconcileLiveStreamSupplyForViewer,
    evaluateLiveStreamFulfillment,
} from './live-stream-sync-contract.js';
export type {
    FotosLiveAudienceMode,
    FotosLiveAudienceFilter,
    FotosLiveVisibilityMode,
    FotosLiveFeedVisibility,
    FotosLiveRemoteWakePolicy,
    FotosLiveTransportKind,
    FotosSuppliedLiveSourceKind,
    FotosSuppliedLiveStreamItem,
    FotosLiveStreamSupplyPayload,
    FotosLiveWatchMode,
    FotosLiveStreamWatchRequest,
    FotosLiveStreamDemandPayload,
    FotosLivePeerIdentity,
    FotosMatchedLiveSupply,
    FotosLiveFulfillmentAction,
    FotosLiveFulfillmentPlan,
} from './live-stream-sync-contract.js';
export type {
    FotosSuppliedCollectionItem,
    FotosCollectionSupplyPayload,
    FotosCollectionDemandMode,
    FotosCollectionDemandPolicy,
    FotosCollectionDemandEntry,
    FotosCollectionDemandPayload,
    FotosPeerCollectionSyncItem,
} from './collection-sync-contract.js';
export type {
    FotosEntry,
    FotosManifest,
    FotosAuthenticityAttestation,
    FotosShareManifest,
    FotosShareCertificate,
    FotosShareCertificateChain,
    FotosShareIndex,
    FotosSharePinProof,
    FotosShareScopeKind,
    FotosShareCertificateStatus,
} from './recipes/FotosRecipes.js';
export {
    FOTOS_DEVICE_BOOK_ROLES,
    isFotosDeviceBookRole,
    FotosDeviceBookRecipes,
    FotosDeviceBookRecipe,
} from './recipes/FotosDeviceBookRecipes.js';
export type {
    FotosDeviceBookRole,
    FotosDeviceBook,
} from './recipes/FotosDeviceBookRecipes.js';
export {
    FOTOS_MEDIA_VARIANT_ROLES,
    FOTOS_MEDIA_LOCATOR_PLATFORMS,
    FOTOS_MEDIA_LOCATOR_KINDS,
    FOTOS_MEDIA_LOCATOR_SCOPES,
    isFotosMediaVariantRole,
    isFotosMediaLocatorPlatform,
    isFotosMediaLocatorKind,
    isFotosMediaLocatorScope,
    FotosMediaRecipes,
    FotosMediaVariantRecipe,
    FotosMediaLocatorRecipe,
} from './recipes/FotosMediaRecipes.js';
export type {
    FotosMediaVariantRole,
    FotosMediaLocatorPlatform,
    FotosMediaLocatorKind,
    FotosMediaLocatorScope,
    FotosMediaVariant,
    FotosMediaLocator,
} from './recipes/FotosMediaRecipes.js';
export {
    GalleryTrieRecipes,
    GalleryCaptureTrieNodeRecipe,
    GalleryCaptureTrieRootRecipe,
    GalleryUpdatedTrieNodeRecipe,
    GalleryUpdatedTrieRootRecipe,
    GalleryFolderTrieNodeRecipe,
    GalleryFolderTrieRootRecipe,
    GalleryTagTrieNodeRecipe,
    GalleryTagTrieRootRecipe,
    GalleryPersonTrieNodeRecipe,
    GalleryPersonTrieRootRecipe,
    GalleryFaceGroupTrieNodeRecipe,
    GalleryFaceGroupTrieRootRecipe,
    GalleryDetectedFaceTrieNodeRecipe,
    GalleryDetectedFaceTrieRootRecipe,
} from './recipes/GalleryTrieRecipes.js';
export type {GalleryTrieNode, GalleryTrieRoot} from './recipes/GalleryTrieRecipes.js';

export {
    FOTOS_MEDIA_STREAM_SERVICE_ID,
    MEDIA_STREAM_LEASE_TTL_MS,
    MEDIA_STREAM_RENEW_INTERVAL_MS,
    MEDIA_STREAM_REQUEST_TIMEOUT_MS,
    MEDIA_STREAM_TOKEN_BYTES,
    FotosMediaLeaseRegistry,
    createLeaseRequestHandler,
    createRevokeHandler,
    findAuthorizingScope,
    isMediaStreamRequest,
    isStreamOpenSuccess,
    pushStreamRevoke,
    startMediaStreamLeaseService,
} from './media-stream-protocol.js';
export type {
    AuthorizeStreamLease,
    LeaseAssetErrorCode,
    LeaseAssetResolution,
    MediaStreamLane,
    MediaStreamLaneSource,
    MediaStreamLease,
    MediaStreamOpenErrorCode,
    MediaStreamRevokeReason,
    MediaStreamRegistryOptions,
    MediaStreamRenewErrorCode,
    MediaStreamRequest,
    MediaStreamResponse,
    MediaStreamRole,
    MediaStreamScopeGrant,
    MediaStreamServiceDeps,
    MediaStreamTranscode,
    StreamEndpoint,
} from './media-stream-protocol.js';
export {recordFotosAcquisition, traceFotosAcquisitions} from './media-acquisition.js';
export {projectFotosEntryReferences} from './fotos-entry-projection.js';
export {applyGalleryDelta, type FotosGalleryDelta} from './fotos-gallery-delta.js';
export {
    FOTOS_ANALYSIS_CAPABILITIES,
    FOTOS_CAPABILITY_VERSION,
    FOTOS_CAPABILITY_METHODS,
    FOTOS_ENRICHMENT_MODELS,
    FOTOS_FACE_RECOGNITION,
    FOTOS_FACE_RECOGNITION_CAPABILITY_KEYWORD,
    FOTOS_FACE_RECOGNITION_CONTEXT,
    FOTOS_FACE_RECOGNITION_LANE_CAPABILITIES,
    FOTOS_FACE_RECOGNITION_MODELS,
    FOTOS_LIBRARY,
    FOTOS_ENRICHMENT,
    FOTOS_SHARING,
    buildAnalysisRuntimeDemand,
    buildFaceRecognitionLane,
    buildFaceRecognitionRuntimeDemand,
    buildFaceRecognitionRuntimeSupply,
    buildFaceRecognitionSupplyPatch,
    explainFaceRecognitionMismatch,
    fotosModelCapabilityTag,
    fotosSupplierRoles,
    matchAnalysisSuppliers,
    matchFaceRecognitionSuppliers,
} from './fotos-capabilities.js';
export type {
    BuildAnalysisRuntimeDemandParams,
    BuildFaceRecognitionLaneParams,
    BuildFaceRecognitionRuntimeSupplyParams,
    FaceRecognitionSupplyPatch,
    FaceRecognitionSupplyPatchParams,
    FotosAnalysisCapabilityId,
    FotosAnalysisCapabilitySpec,
    FotosAnalysisSupplierMatch,
    FotosCapability,
    FotosCapabilityAdvertisement,
    FotosSupplierBinding,
    FotosEnrichmentModel,
    FotosFaceRecognitionModel,
    FotosEnrichmentRequest,
    FotosEnrichmentResult,
    MatchFotosAnalysisSuppliersOptions,
} from './fotos-capabilities.js';
export {
    reconcileFotosGalleryAlbums, type FotosObservedGalleryAlbum, type ReconcileFotosGalleryAlbumsParams,
} from './fotos-gallery-albums.js';
export {
    buildFotosGalleryAlbumBindingId, createFotosGalleryAlbumBinding, isFotosGalleryAlbumBindingFromLibrary,
    type FotosGalleryAlbumPlatform,
} from './fotos-gallery-album-binding.js';
export type {FotosGalleryAlbumBinding} from './recipes/FotosRecipes.js';
export {decodeFotosFaceDetections, FACE_DETECTIONS_MIME, FOTOS_MAX_FACE_DETECTIONS_BYTES, normalizeFotosFaceName} from './face-detections.js';
export type {FotosFaceDetection, FotosFaceDetections} from './face-detections.js';
export type {RecordFotosAcquisitionParams} from './media-acquisition.js';
export {FotosAcquisitionRecipes} from './recipes/FotosAcquisitionRecipes.js';
export type {FotosAcquisitionClaim, FotosAcquisitionMethod, FotosAcquisitionContext, FotosAcquisitionPremise} from './recipes/FotosAcquisitionRecipes.js';
export {
    FOTOS_VARIANT_ROLE_ORDER,
    FOTOS_VISUAL_VARIANT_ROLES,
    formatByteSize,
    formatMetadataTimestamp,
    formatFocalLength,
    formatAperture,
    formatShutterSpeed,
    formatVariantRole,
    normalizePhotoTag,
    normalizePhotoTags,
    normalizeOptionalMetadataText,
    normalizeOptionalMetadataIso,
    normalizeOptionalMetadataGps,
    basenameFromPhotoPath,
    extractExifFromFotosEntry,
    createFotosMetadataDraft,
    createFotosMetadataDraftFromEntry,
    validateFotosMetadataDraft,
    mergeFotosMetadataExif,
    applyFotosMetadataPatchToRecord,
    applyFotosMetadataPatchToFotosEntry,
    buildFotosVersionSnapshotFromEntry,
    describeFotosVersionChanges,
    buildIndexHtmlMetadataAttrs,
} from './photo-metadata.js';
export type {
    FotosMetadataExif,
    FotosMetadataExifPatch,
    FotosMetadataPatch,
    FotosMetadataDraft,
    FotosMetadataRecord,
    FotosEntryVersionSnapshot,
    FotosMediaVariantInfo,
    FotosContentVersions,
    ValidateFotosMetadataDraftResult,
} from './photo-metadata.js';
export {
    createLiveDeviceCapabilities,
    createDefaultLiveFeedConfig,
    clampLiveFeedConfig,
    hasRetainedLiveCache,
    deriveLiveFeedSection,
    canPreviewFeedInAvailable,
    partitionGalleryLiveFeeds,
    transitionLiveFeedOnStop,
    transitionLiveFeedOnDiscardCache,
    resolveLiveFeedDemand,
} from './live-streams.js';
export type {
    LiveCacheMode,
    LiveIngestSelection,
    LiveStagingCacheBudget,
    LiveStagingCacheIndex,
    LiveStagingMediaKind,
    LiveStagingSegmentMeta,
    FotosLiveSection,
    FotosLiveSourceKind,
    FotosLiveFeedPhase,
    FotosLiveMediaKinds,
    FotosLiveQualityPreset,
    FotosLivePersistMode,
    FotosLiveDeviceTier,
    FotosLiveSourceCapabilities,
    FotosLiveDeviceCapabilities,
    FotosLiveFeedConfig,
    FotosLiveFeed,
    FotosLiveGallerySections,
    FotosLiveDemandProfile,
    CreateLiveDeviceCapabilitiesOptions,
} from './live-streams.js';
export {LiveTileBatchScheduler} from './live-tile-scheduler.js';
export type {
    FotosLiveTileFrameUpdate,
    LiveTileBatchUpdate,
    LiveTileBatchSchedulerStats,
    LiveTileBatchSchedulerOptions,
} from './live-tile-scheduler.js';
export {buildFotosEntryFromLiveIngest} from './live-stream-ingest.js';
export type {
    FotosLiveIngestThumbnail,
    FotosLiveIngestAsset,
    FotosLiveIngestMaterialization,
} from './live-stream-ingest.js';
