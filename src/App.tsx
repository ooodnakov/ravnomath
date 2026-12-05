import { useEffect, useState } from 'react';
import { AdminApp } from './admin/AdminApp';
import { parseStudentRoute } from './navigation';
import { StudyWorkbench } from './workspace/StudyWorkbench';

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (path === '/admin' || path.startsWith('/admin/')) {
    return <AdminApp />;
  }

  return <StudyWorkbench route={parseStudentRoute(path)} />;
}
