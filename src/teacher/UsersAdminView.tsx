import { InvitesMcpPanel } from './InvitesMcpPanel';
import { UsersTablePanel } from './UsersTablePanel';
import type { Course, PlatformUser } from './teacherTypes';

export interface UsersAdminViewProps {
  mode: 'invites' | 'users';
  currentUser: PlatformUser;
  courses: Course[];
  onUsersMutated?: () => void;
}

export function UsersAdminView({
  mode,
  currentUser,
  courses,
  onUsersMutated,
}: UsersAdminViewProps) {
  if (mode === 'users') {
    return <UsersTablePanel currentUser={currentUser} onUsersMutated={onUsersMutated} />;
  }
  return <InvitesMcpPanel currentUser={currentUser} courses={courses} />;
}
