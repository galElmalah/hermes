/**
 * Mounted once by the app shell. Loads the add-food sheet chunk the first time the sheet opens
 * (and on idle afterwards), so the shell stays light.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { useAddFood } from './addStore';

const AddFoodSheet = lazy(() => import('./AddFoodSheet').then((m) => ({ default: m.AddFoodSheet })));

export function AddFoodHost() {
  const s = useAddFood();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (s.open) setArmed(true);
  }, [s.open]);
  if (!armed && !s.open) return null;
  return (
    <Suspense fallback={null}>
      <AddFoodSheet />
    </Suspense>
  );
}
