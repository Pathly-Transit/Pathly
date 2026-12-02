import { collection, deleteDoc, doc, getDocs, limit, onSnapshot, orderBy, query, type Timestamp, type Unsubscribe } from 'firebase/firestore';

import { db } from '../lib/firebase';

const MAX_INBOX_ENTRIES = 50;

/** One alert on a saved line, written by the backend (firebase/functions/src/routeAlerts.ts). */
export type AlertInboxEntry = {
  id: string;
  title: string;
  body: string;
  sentAt: Date | null;
  /** The line it's about; absent from entries written before the backend recorded it. */
  agencyId?: string;
  routeId?: string;
};

/** Removes every alert in the rider's inbox (new ones still arrive); resolves to how many there were. */
export async function clearAlertInbox(uid: string): Promise<number> {
  const snapshot = await getDocs(collection(db, 'users', uid, 'alertInbox'));
  await Promise.all(snapshot.docs.map((entry) => deleteDoc(doc(db, 'users', uid, 'alertInbox', entry.id))));
  return snapshot.docs.length;
}

/** Newest-first listener; `sentAt` is null briefly while a just-written server timestamp is pending. */
export function subscribeToAlertInbox(uid: string, onChange: (entries: AlertInboxEntry[]) => void, onError: () => void): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'users', uid, 'alertInbox'), orderBy('sentAt', 'desc'), limit(MAX_INBOX_ENTRIES)),
    (snapshot) => onChange(snapshot.docs.map((entry) => {
      const data = entry.data() as { title?: string; body?: string; sentAt?: Timestamp | null; agencyId?: string; routeId?: string };
      return {
        id: entry.id,
        title: data.title ?? 'Service alert',
        body: data.body ?? '',
        sentAt: data.sentAt?.toDate() ?? null,
        // The line it's about, so its badge takes the line's color. Left out, every badge went gray.
        ...(data.agencyId ? { agencyId: data.agencyId } : {}),
        ...(data.routeId ? { routeId: data.routeId } : {}),
      };
    })),
    onError,
  );
}
