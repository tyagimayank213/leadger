import { QueryClient, useMutation, useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { api, newKey } from './api';

export const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });

export type Family = { id: string; name: string; spaceId: string | null; memberId: string; role: string; permissions: string[] };
export type Me = { id: string; fullName: string; email: string; personalSpaceId: string; families: Family[] };
export type Account = { id: string; name: string; type: string; groupName: string | null; status: string; needsReview: boolean; isDebt: boolean; balance: string; card: { limit: string; available: string; statementDay: number } | null };
export type Category = { id: string; name: string; kind: 'income' | 'expense' };
export type Transaction = { id: string; number: number; type: string; description: string; notes: string | null; on: string; amount: string; needsReview: boolean; category: string | null; from: string | null; to: string | null; reversed: boolean; isReversal: boolean };
export type PlanItem = { id: string; section: 'salary' | 'expense'; name: string; kind: string; payMethod: 'cash' | 'online' | null; isCommittee: boolean; planned: string; paid: string; left: string; saved: string; done: boolean; paidOn: string | null };
type Totals = { planned: string; paid: string; left: string };
export type Plan = { month: string; salary: Totals; expense: Totals; items: PlanItem[] };
export type Summary = { income: string; expense: string; available: string; owedToUs: string; committees: string; investments: string; cardsDue: string; netWorth: string; months: { month: string; income: string; expense: string }[]; categories: { name: string; amount: string }[] };
export type Pot = { id: string; name: string; amount: string; target: string | null; needsReview: boolean };
export type Place = { id: string; name: string; kind: string; amount: string; needsReview: boolean };
export type Savings = { total: string; stillToCome: string; groups: { name: string | null; setAside: string; found: string; difference: string; pots: Pot[]; places: Place[] }[] };
export type Commitment = { id: string; name: string; kind: 'loan' | 'instalment' | 'committee'; endsOn: string; monthly: string; instalments: number; paidCount: number; leftCount: number; paid: string; left: string; payout: string | null; saved: string | null; needsReview: boolean };
export type Member = { id: string; displayName: string; role: string; status: string; hasLogin: boolean; isYou: boolean };

export const useMe = (enabled = true) => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), enabled });
export function useFamily() {
  const me = useMe();
  return { me: me.data, family: me.data?.families[0], can: (code: string) => !!me.data?.families[0]?.permissions.includes(code) };
}
/** Everything about one space lives under its id, so saving anything in it refreshes all of its screens. */
export const useSpace = <T>(spaceId: string | null | undefined, path: string) => useQuery({ queryKey: ['space', spaceId, path], queryFn: () => api<T>(`/spaces/${spaceId}/${path}`), enabled: !!spaceId });

/** Keeps one key per attempt, so a retry after a lost connection can never save the money twice. */
export function useSave<B>(path: string | ((body: B) => string), options: { method?: string; onDone?: () => void } = {}) {
  const key = useRef(newKey());
  return useMutation({
    mutationFn: (body: B) => api<{ id: string }>(typeof path === 'string' ? path : path(body), { method: options.method ?? 'POST', body, key: key.current }),
    onSuccess: async () => {
      key.current = newKey();
      await queryClient.invalidateQueries();
      options.onDone?.();
    },
  });
}
