export interface Member {
  id: string;
  email: string;
  username: string;
  role: 'owner' | 'client';
  status: 'pending' | 'active' | 'suspended';
  rateBps: number;
  feeVersion: number;
  acceptedVersion: number | null;
  syncEnabled: boolean;
  marketEnabled: boolean;
}

export interface Invitation {
  id: string;
  email: string;
  name: string;
  rateBps: number;
  createdAt: string;
  expiresAt: string;
  status: 'invited' | 'unverified' | 'registered' | 'revoked' | 'expired';
  clientId: string | null;
}

export interface Ticket {
  id: string;
  clientId: string;
  subject: string;
  status: 'open' | 'resolved';
  updatedAt: string;
  messages: {author:'owner' | 'client'; body:string; createdAt:string}[];
}

let actor = '';
export function bindActor(id: string) {
  if (actor !== id) window.dispatchEvent(new Event('boi:identity-changed'));
  actor = id;
}

export class MembershipError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function memberRequest<T>(op: string, payload?: Record<string,unknown>): Promise<T> {
  const res = await fetch('/api/members?op=' + encodeURIComponent(op), {
    method: payload === undefined ? 'GET' : 'POST',
    headers: {
      ...(payload === undefined ? {} : {'Content-Type':'application/json'}),
      ...(actor ? {'X-Boi-Member':actor} : {}),
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    if (actor && (res.status === 401 || res.status === 403) && op !== 'session')
      window.dispatchEvent(new Event('boi:recheck'));
    throw new MembershipError(res.status, data?.error || 'Could not verify your account. Please try again.');
  }
  return data as T;
}
