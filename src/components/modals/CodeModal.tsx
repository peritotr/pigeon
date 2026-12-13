import { lazy, Suspense } from 'react';
import { useUiStore } from '../../store/useUiStore';

// Language modes are only loaded when the generator is first opened.
const CodeGenerator = lazy(() => import('./CodeGenerator'));

export function CodeModal() {
  const open = useUiStore((s) => s.modal === 'code');
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <CodeGenerator />
    </Suspense>
  );
}
