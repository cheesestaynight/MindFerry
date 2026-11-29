import AdminUsersView from './AdminUsersView';
import AdminGate from './AdminGate';

export function AdminUsersRoute() {
  return (
    <AdminGate>
      <AdminUsersView />
    </AdminGate>
  );
}
