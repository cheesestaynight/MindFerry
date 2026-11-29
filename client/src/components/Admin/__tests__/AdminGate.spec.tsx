import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { mockBridgeClient } from 'test/bridgeMocks';

let mockUser: { role?: string } | undefined;

jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: mockUser }) }));
jest.mock('@librechat/client', () => mockBridgeClient);

import AdminGate from '../AdminGate';

const renderGate = () =>
  render(
    <MemoryRouter initialEntries={['/admin/users']}>
      <Routes>
        <Route
          path="/admin/users"
          element={
            <AdminGate>
              <p data-testid="page" />
            </AdminGate>
          }
        />
        <Route path="/c/new" element={<p data-testid="home" />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  mockUser = { role: 'ADMIN' };
});

describe('AdminGate', () => {
  it('shows the page to an admin', () => {
    renderGate();
    expect(screen.getByTestId('page')).toBeInTheDocument();
  });

  it.each([[{ role: 'USER' }], [{ role: 'custom-role' }], [{}], [undefined]])(
    'sends everyone else home (%p)',
    (user) => {
      mockUser = user;
      renderGate();
      expect(screen.getByTestId('home')).toBeInTheDocument();
      expect(screen.queryByTestId('page')).not.toBeInTheDocument();
    },
  );
});
