import { useEffect, useState } from 'react';
import { StudentApp } from './student/StudentApp';
import { NotesApp } from './notes/NotesApp';
import { AdminApp } from './admin/AdminApp';

function noteIdFromPath(path: string): string | null {
  const match = /^\/notes\/([^/]+)\/?$/.exec(path);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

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

  if (path === '/notes' || path.startsWith('/notes/')) {
    return <NotesApp noteId={noteIdFromPath(path)} />;
  }

  return <StudentApp />;
}
