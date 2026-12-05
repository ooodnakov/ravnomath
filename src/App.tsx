import { useEffect, useState } from 'react';
import { StudentApp } from './student/StudentApp';
import { AdminApp } from './admin/AdminApp';

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const isAdmin = path === '/admin' || path.startsWith('/admin/');
  return isAdmin ? <AdminApp /> : <StudentApp />;
}
