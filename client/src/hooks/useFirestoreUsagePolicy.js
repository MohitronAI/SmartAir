import { useEffect, useState } from 'react';
import { getFirestoreUsagePolicy, subscribeFirestoreUsage } from '../services/firestoreUsage';

export function useFirestoreUsagePolicy(additionalEstimate = null) {
  const [, setRevision] = useState(0);
  useEffect(() => subscribeFirestoreUsage(() => setRevision(revision => revision + 1)), []);
  return getFirestoreUsagePolicy(additionalEstimate);
}
