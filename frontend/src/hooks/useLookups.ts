import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api';

export interface Lookups {
  destinations: { id: string; name: string; slug: string; region: string; isActive: boolean }[];
  categories: { id: string; name: string; slug: string }[];
  departureCities: { id: string; name: string; isActive: boolean }[];
  packageTypes: { id: string; name: string; isActive: boolean }[];
  users: { id: string; name: string; role: string }[];
}

export function useLookups() {
  return useQuery({ queryKey: ['lookups'], queryFn: () => api.get<Lookups>('/catalogue/lookups'), staleTime: 5 * 60_000 });
}

/** Consultants / sales users that can own enquiries. */
export const salesUsers = (l?: Lookups) => (l?.users ?? []).filter((u) => ['CONSULTANT', 'SALES_MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(u.role));
export const opsUsers = (l?: Lookups) => (l?.users ?? []).filter((u) => ['OPERATIONS', 'ADMIN', 'SUPER_ADMIN', 'SALES_MANAGER'].includes(u.role));
