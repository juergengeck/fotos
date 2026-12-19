export interface FotosFoundationPhase {
  key: string;
  title: string;
  status: 'wired' | 'next';
  summary: string;
}

export interface FotosRuntimePipeline {
  key: string;
  title: string;
  status: 'active' | 'planned';
  summary: string;
}

export const fotosFoundationPhases: FotosFoundationPhase[] = [
  {
    key: 'identity',
    title: 'Identity and MultiUser',
    status: 'wired',
    summary: 'Boots through ONE MultiUser login, encrypted local storage, recipe registration, and device instance ownership.',
  },
  {
    key: 'settings',
    title: 'Settings, secrets, and devices',
    status: 'wired',
    summary: 'Persists fotos settings alongside shared device, glue, and secret plans so mobile state stays compatible across ONE apps.',
  },
  {
    key: 'discovery',
    title: 'mDNS and direct LAN transport',
    status: 'wired',
    summary: 'Advertises and discovers peers on the local network with authenticated QUICVC, WebRTC, and commserver fallback.',
  },
  {
    key: 'users',
    title: 'User and instance management',
    status: 'wired',
    summary: 'Exposes the local instance, paired Fire TVs, trusted contacts, and trust levels directly in the Devices tab.',
  },
  {
    key: 'chum',
    title: 'CHUM sharing policy',
    status: 'wired',
    summary: 'Enforces fotos-specific CHUM filters and signed share certificates so scoped manifests, previews, and media reach only approved peers.',
  },
  {
    key: 'streaming',
    title: 'TV pairing and on-demand streaming',
    status: 'wired',
    summary: 'Pairs Fire TV sticks via QR or Universal Links, syncs TV-HD previews, and streams full-resolution videos directly over LAN range leases.',
  },
  {
    key: 'enrichment',
    title: 'Distributed analysis runs',
    status: 'next',
    summary: 'Hand off face detection and semantic indexing runs to a stronger trusted peer when available.',
  },
];

export const fotosPlannedRuns: FotosRuntimePipeline[] = [
  {
    key: 'library-ingest',
    title: 'library-ingest',
    status: 'active',
    summary: 'Indexes Apple Photos and Android MediaStore references into ONE FotosEntry, FotosManifest, and album collections with zero-copy original serving.',
  },
  {
    key: 'manifest-sync',
    title: 'manifest-sync',
    status: 'active',
    summary: 'Replicates scoped FotosShareManifest, signed FotosShareCertificate chains, and FotosShareIndex updates over CHUM.',
  },
  {
    key: 'trusted-share',
    title: 'trusted-share',
    status: 'active',
    summary: 'Publishes and revokes selected collections per Fire TV or trusted peer with thin-receiver video exclusion and TV-HD previews.',
  },
  {
    key: 'media-streaming',
    title: 'media-streaming',
    status: 'active',
    summary: 'Serves authenticated zero-copy HTTP range leases and live casting directly from the device gallery to paired Fire TVs.',
  },
  {
    key: 'analysis-enrichment',
    title: 'analysis-enrichment',
    status: 'planned',
    summary: 'Runs face and semantic analysis locally or offloads it to a stronger trusted peer over ONE.',
  },
];
