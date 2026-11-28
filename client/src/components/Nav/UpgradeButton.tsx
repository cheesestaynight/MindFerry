import { Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuthContext } from '~/hooks/AuthContext';
import { useGetBillingSubscription } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { Button, TooltipAnchor } from '@librechat/client';
import type { LibraryButtonProps } from '~/components/Nav/LibraryButton';

/**
 * Upgrade entry in the sidebar. Hidden once the user is Pro or Founding,
 * and hidden for signed-out visitors (the button needs a subscription).
 */
export default function UpgradeButton({
  side = 'right',
  onNavigate,
  layout = 'icon',
}: LibraryButtonProps) {
  const localize = useLocalize();
  const { isAuthenticated } = useAuthContext();
  const { data: subscription } = useGetBillingSubscription({
    enabled: isAuthenticated === true,
  });
  const isRow = layout === 'row';
  const label = localize('com_nav_upgrade');
  if (isAuthenticated !== true || subscription?.isPro === true) {
    return null;
  }

  const onClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    onNavigate?.();
  };

  const button = (
    <Button
      asChild
      variant='ghost'
      size={isRow ? 'row' : 'icon'}
      data-testid='nav-upgrade-button'
      aria-label={label}
    >
      <Link to='/pricing' onClick={onClick}>
        <Sparkles />
        {isRow && <span>{label}</span>}
      </Link>
    </Button>
  );

  if (isRow) {
    return button;
  }

  return <TooltipAnchor side={side} description={label} render={button} />;
}
