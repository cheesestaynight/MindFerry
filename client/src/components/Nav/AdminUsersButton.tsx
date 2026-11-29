import { Users } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { SystemRoles } from 'librechat-data-provider';
import { Button, TooltipAnchor } from '@librechat/client';
import { useAuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

interface AdminUsersButtonProps {
  side?: 'right' | 'bottom';
  /** Mobile dismisses the drawer on navigation; the desktop rail stays put. */
  onNavigate?: () => void;
  /** `icon` is the rail's square with a tooltip; `row` is the mobile drawer's labelled entry. */
  layout?: 'icon' | 'row';
}

/** Admin users page entry in the sidebar. Shown only to an admin. */
export default function AdminUsersButton({
  side = 'right',
  onNavigate,
  layout = 'icon',
}: AdminUsersButtonProps) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { pathname } = useLocation();
  const isActive = pathname.startsWith('/admin/users');

  if (user?.role !== SystemRoles.ADMIN) {
    return null;
  }

  const isRow = layout === 'row';
  const button = (
    <Button
      asChild
      variant="ghost"
      size={isRow ? 'row' : 'icon'}
      aria-pressed={isActive}
      className={cn(
        'shrink-0',
        isActive ? 'bg-surface-active-alt text-text-primary' : 'text-text-secondary',
        isRow ? 'w-full justify-start' : 'h-9 w-9',
      )}
    >
      <Link
        to="/admin/users"
        data-testid="nav-admin-users-button"
        aria-label={isRow ? undefined : localize('com_admin_users_nav')}
        onClick={(event) => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
            return;
          }
          onNavigate?.();
        }}
      >
        <Users className="h-5 w-5 shrink-0" aria-hidden="true" />
        {isRow && (
          <span className="text-text-primary min-w-0 truncate text-sm font-medium">
            {localize('com_admin_users_nav')}
          </span>
        )}
      </Link>
    </Button>
  );

  if (isRow) {
    return button;
  }
  return (
    <TooltipAnchor side={side} description={localize('com_admin_users_nav')} render={button} />
  );
}
