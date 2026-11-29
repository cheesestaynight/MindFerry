import { Navigate } from 'react-router-dom';
import { SystemRoles } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useAuthContext } from '~/hooks/AuthContext';

/** The admin users page exists only for an admin. The server still enforces
 *  the capability on every request; this only keeps the page out of sight. */
export default function AdminGate({ children }: { children: ReactNode }) {
  const { user } = useAuthContext();
  if (user?.role !== SystemRoles.ADMIN) {
    return <Navigate to="/c/new" replace />;
  }
  return <>{children}</>;
}
