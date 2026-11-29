import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { mockBridgeClient } from 'test/bridgeMocks';

let mockUser: { role?: string } | undefined;

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: mockUser }) }));
jest.mock('@librechat/client', () => mockBridgeClient);

import AdminUsersButton from '../AdminUsersButton';

const renderButton = (layout?: 'icon' | 'row') =>
  render(<AdminUsersButton layout={layout} />, { wrapper: MemoryRouter });

beforeEach(() => {
  mockUser = { role: 'ADMIN' };
});

describe('AdminUsersButton', () => {
  it('links an admin to the users page', () => {
    renderButton();
    expect(screen.getByTestId('nav-admin-users-button')).toHaveAttribute('href', '/admin/users');
  });

  it.each([[{ role: 'USER' }], [{}], [undefined]])(
    'leaves no gap for someone who is not an admin (%p)',
    (user) => {
      mockUser = user;
      expect(renderButton().container).toBeEmptyDOMElement();
    },
  );

  it('carries its own label as a row', () => {
    renderButton('row');
    expect(screen.getByText('com_admin_users_nav')).toBeInTheDocument();
  });
});
