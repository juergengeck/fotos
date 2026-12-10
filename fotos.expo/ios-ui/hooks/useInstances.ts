import { useState, useEffect, useCallback, useRef } from 'react';
import { useModel } from './ModelContext';
import type Model from '../Model';
import type { InstanceEntry } from '@vger/vger.core/plans/InstanceRegistryPlan.js';

export type { InstanceEntry };

export interface UseInstancesReturn {
  /** User's own devices (IoM - Internet of Me) */
  myInstances: InstanceEntry[];
  /** Contact devices grouped by personId (IoP - Internet of People) */
  contactInstances: Map<string, InstanceEntry[]>;
  /** This device */
  localInstance: InstanceEntry | null;
  /** Loading state */
  isLoading: boolean;
  /** Error if any */
  error: Error | null;
  /** Refresh all instance data */
  refresh: () => Promise<void>;
}

interface CachedInstancesSnapshot {
  ownerId: string | undefined;
  myInstances: InstanceEntry[];
  contactInstances: Map<string, InstanceEntry[]>;
  localInstance: InstanceEntry | null;
}

const cachedSnapshots = new WeakMap<Model, CachedInstancesSnapshot>();

function partitionInstances(
  allInstances: InstanceEntry[],
  ownerId: string | undefined,
): {
  myInstances: InstanceEntry[];
  contactInstances: Map<string, InstanceEntry[]>;
  localInstance: InstanceEntry | null;
} {
  const myInstances: InstanceEntry[] = [];
  const contactInstances = new Map<string, InstanceEntry[]>();
  let localInstance: InstanceEntry | null = null;

  for (const inst of allInstances) {
    if (inst.isLocal) {
      localInstance = inst;
    }
    if (inst.trustLevel === 'me') {
      myInstances.push(inst);
    } else if (inst.personId !== ownerId) {
      const existing = contactInstances.get(inst.personId);
      if (existing) {
        existing.push(inst);
      } else {
        contactInstances.set(inst.personId, [inst]);
      }
    }
  }

  return { myInstances, contactInstances, localInstance };
}

/**
 * Hook for accessing Instance Management data (IoM/IoP)
 *
 * Provides unified view of:
 * - IoM (Internet of Me): User's own devices (trustLevel === 'me')
 * - IoP (Internet of People): Contact devices grouped by person
 */
export function useInstances(): UseInstancesReturn {
  const model = useModel();
  const cached = cachedSnapshots.get(model);
  const initialCache = cached && cached.ownerId === model.ownerId ? cached : undefined;

  const [myInstances, setMyInstances] = useState<InstanceEntry[]>(() => initialCache?.myInstances ?? []);
  const [contactInstances, setContactInstances] = useState<Map<string, InstanceEntry[]>>(
    () => initialCache?.contactInstances ?? new Map(),
  );
  const [localInstance, setLocalInstance] = useState<InstanceEntry | null>(() => initialCache?.localInstance ?? null);
  const [isLoading, setIsLoading] = useState(() => !initialCache);
  const [error, setError] = useState<Error | null>(null);

  const mountedRef = useRef(true);
  const generationRef = useRef(0);

  const loadInstances = useCallback(async () => {
    if (!model.initialized) {
      if (mountedRef.current) setIsLoading(true);
      return;
    }

    const generation = ++generationRef.current;

    try {
      const plan = model.instanceRegistryPlan;
      if (!plan) {
        console.warn('[useInstances] InstanceRegistryPlan not available');
        if (mountedRef.current && generation === generationRef.current) {
          setIsLoading(false);
        }
        return;
      }

      let nextMy: InstanceEntry[];
      let nextContacts: Map<string, InstanceEntry[]>;
      let nextLocal: InstanceEntry | null;

      if (typeof plan.getAllInstances === 'function') {
        const allResponse = await plan.getAllInstances();
        const partitioned = partitionInstances(allResponse.instances, model.ownerId);
        nextMy = partitioned.myInstances;
        nextContacts = partitioned.contactInstances;
        nextLocal = partitioned.localInstance;
        if (!nextLocal && typeof plan.getLocalInstance === 'function') {
          const localResponse = await plan.getLocalInstance();
          nextLocal = localResponse.instance;
        }
      } else {
        const [myResponse, contactResponse, localResponse] = await Promise.all([
          plan.getMyInstances(),
          plan.getContactInstances(),
          plan.getLocalInstance(),
        ]);
        nextMy = myResponse.instances;
        nextContacts = new Map(Object.entries(contactResponse.instancesByPerson));
        nextLocal = localResponse.instance;
      }

      if (!mountedRef.current || generation !== generationRef.current) {
        return;
      }

      cachedSnapshots.set(model, {
        ownerId: model.ownerId,
        myInstances: nextMy,
        contactInstances: nextContacts,
        localInstance: nextLocal,
      });
      setMyInstances(nextMy);
      setContactInstances(nextContacts);
      setLocalInstance(nextLocal);
      setError(null);
    } catch (err) {
      console.error('[useInstances] Error loading instances:', err);
      if (!mountedRef.current || generation !== generationRef.current) {
        return;
      }
      setError(err instanceof Error ? err : new Error(String(err)));
      setMyInstances([]);
      setContactInstances(new Map());
      setLocalInstance(null);
    } finally {
      if (mountedRef.current && generation === generationRef.current) {
        setIsLoading(false);
      }
    }
  }, [model]);

  useEffect(() => {
    mountedRef.current = true;
    let rafId: number | null = null;
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    // Yield one frame so tab transitions paint cleanly before running synchronous
    // JSI storage reads inside InstanceRegistryPlan.
    rafId = requestAnimationFrame(() => {
      rafId = null;
      initialTimer = setTimeout(() => {
        initialTimer = null;
        if (mountedRef.current) {
          void loadInstances();
        }
      }, 0);
    });

    // Coalesce bursts of connection updates (e.g. startup/pairing/mDNS events).
    const unsubscribe = model.onConnectionsChanged(() => {
      if (debounceTimer !== null) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (mountedRef.current) {
          void loadInstances();
        }
      }, 150);
    });

    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (initialTimer !== null) clearTimeout(initialTimer);
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [model, loadInstances]);

  return {
    myInstances,
    contactInstances,
    localInstance,
    isLoading,
    error,
    refresh: loadInstances,
  };
}
