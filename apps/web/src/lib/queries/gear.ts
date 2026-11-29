/**
 * Gear (shoes, bikes, other kit): the list with totals, CRUD, retire, backfill and the gear of one
 * activity (assign / unassign, optimistic). Keys live under qk.gear; training mutations
 * (invalidateTraining) refresh them too, since deleting or editing an activity moves the totals.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Gear, GearInput, GearPatch, GearSummary } from '@cadence/core/domain';
import { api, call } from '@/lib/api';
import { qk } from '@/lib/query';

export const gearListQuery = {
  queryKey: qk.gear.list,
  queryFn: () => call(api.gear.$get()) as Promise<GearSummary[]>,
  staleTime: 60_000,
};

export const useGear = () => useQuery(gearListQuery);

export function useActivityGear(activityId: string) {
  return useQuery({
    queryKey: qk.gear.activity(activityId),
    queryFn: () => call(api.activities[':id'].gear.$get({ param: { id: activityId } })) as Promise<GearSummary[]>,
    staleTime: 30_000,
  });
}

function useInvalidateGear() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: qk.gear.all });
}

/** Replace one item in the cached list (keeps order). */
function patchList(prev: GearSummary[] | undefined, g: GearSummary): GearSummary[] | undefined {
  if (!prev) return prev;
  return prev.some((x) => x.id === g.id) ? prev.map((x) => (x.id === g.id ? g : x)) : [...prev, g];
}

export function useCreateGear() {
  const qc = useQueryClient();
  const invalidate = useInvalidateGear();
  return useMutation({
    mutationFn: (input: GearInput) => call(api.gear.$post({ json: input })) as Promise<GearSummary>,
    onSuccess: (g) => qc.setQueryData<GearSummary[]>(qk.gear.list, (prev) => patchList(prev, g)),
    onSettled: invalidate,
  });
}

export function useUpdateGear() {
  const qc = useQueryClient();
  const invalidate = useInvalidateGear();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: GearPatch }) => call(api.gear[':id'].$patch({ param: { id }, json: patch })) as Promise<GearSummary>,
    onSuccess: (g) => qc.setQueryData<GearSummary[]>(qk.gear.list, (prev) => patchList(prev, g)),
    onSettled: invalidate,
  });
}

export function useDeleteGear() {
  const qc = useQueryClient();
  const invalidate = useInvalidateGear();
  return useMutation({
    mutationFn: (id: string) => call(api.gear[':id'].$delete({ param: { id } })) as Promise<{ gear: Gear; activityIds: string[] }>,
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: qk.gear.list });
      const prev = qc.getQueryData<GearSummary[]>(qk.gear.list);
      qc.setQueryData<GearSummary[]>(qk.gear.list, (p) => p?.filter((g) => g.id !== id));
      return { prev };
    },
    onError: (_e, _id, ctx) => ctx?.prev && qc.setQueryData(qk.gear.list, ctx.prev),
    onSettled: invalidate,
  });
}

/** Undo of a delete: the item and its activity links come back. */
export function useRestoreGear() {
  const invalidate = useInvalidateGear();
  return useMutation({
    mutationFn: (deleted: { gear: Gear; activityIds: string[] }) => call(api.gear.restore.$post({ json: deleted })) as Promise<GearSummary>,
    onSettled: invalidate,
  });
}

export function useBackfillGear() {
  const invalidate = useInvalidateGear();
  return useMutation({
    mutationFn: ({ id, from }: { id: string; from?: string }) =>
      call(api.gear[':id'].backfill.$post({ param: { id }, json: from ? { from } : {} })) as Promise<{ linked: number; gear: GearSummary }>,
    onSettled: invalidate,
  });
}

/** Add or remove one item on an activity; the activity's gear updates optimistically. */
export function useToggleActivityGear(activityId: string) {
  const qc = useQueryClient();
  const key = qk.gear.activity(activityId);
  return useMutation({
    mutationFn: ({ gear, on }: { gear: GearSummary; on: boolean }) => {
      const param = { id: activityId, gearId: gear.id };
      return call(on ? api.activities[':id'].gear[':gearId'].$post({ param }) : api.activities[':id'].gear[':gearId'].$delete({ param })) as Promise<GearSummary[]>;
    },
    onMutate: async ({ gear, on }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<GearSummary[]>(key);
      qc.setQueryData<GearSummary[]>(key, (p = []) => (on ? (p.some((g) => g.id === gear.id) ? p : [...p, gear]) : p.filter((g) => g.id !== gear.id)));
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(key, ctx.prev),
    onSuccess: (list) => qc.setQueryData(key, list),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.gear.list }),
  });
}
