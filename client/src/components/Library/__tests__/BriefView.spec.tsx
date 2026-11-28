import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { mockClient } from 'test/libraryMocks';

const mockCreate = jest.fn();
const mockToast = jest.fn();
let mockDocuments: { data?: { documents: { id: string; title: string }[] } } = {};
let mockBriefs: { data?: { briefs: typeof BRIEF[] } } = {};
let createOptions: {
  onSuccess?: (data: { brief: typeof BRIEF }) => void;
  onError?: (error: unknown) => void;
} = {};

const DOCS = [
  { id: 'doc-a', title: 'Sleep and health' },
  { id: 'doc-b', title: 'Exercise basics' },
];
const BRIEF = {
  id: 'brief-1',
  question: 'What do my sources say about sleep?',
  language: 'en' as const,
  documentIds: ['doc-a'],
  status: 'ready' as const,
  markdown: '# Sleep\n\nBased on 1 saved source.',
  html: '<html lang="en"><body>Sleep</body></html>',
  wordCount: 120,
  sourcesUsed: 1,
  costUsd: 0.0377,
  inputTokens: 1000,
  outputTokens: 200,
  error: null,
  createdAt: '2026-11-25T20:00:00.000Z',
  updatedAt: '2026-11-25T20:01:00.000Z',
};

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}:${Object.values(vars).join(',')}` : key,
}));
jest.mock('~/common', () => ({ NotificationSeverity: { ERROR: 'error', SUCCESS: 'success' } }));
jest.mock('@librechat/client', () => ({
  ...mockClient,
  useToastContext: () => ({ showToast: mockToast }),
}));
jest.mock('~/data-provider', () => ({
  useLibraryDocumentsQuery: () => mockDocuments,
  useLibraryBriefsQuery: () => mockBriefs,
  useCreateLibraryBriefMutation: (options: typeof createOptions) => {
    createOptions = options;
    return { mutate: mockCreate, isLoading: false };
  },
}));

import BriefView from '../BriefView';

const renderView = () => render(<BriefView />, { wrapper: MemoryRouter });

beforeEach(() => {
  mockDocuments = { data: { documents: DOCS } };
  mockBriefs = { data: { briefs: [] } };
});
afterEach(() => jest.clearAllMocks());

describe('BriefView', () => {
  it('lists the documents to pick from', () => {
    renderView();

    expect(screen.getByText('Sleep and health')).toBeInTheDocument();
    expect(screen.getByText('Exercise basics')).toBeInTheDocument();
    expect(screen.getByText('com_library_brief_empty')).toBeInTheDocument();
  });

  it('needs a question and a document before it can run', () => {
    renderView();
    const run = screen.getByRole('button', { name: 'com_library_brief_run' });
    expect(run).toBeDisabled();

    fireEvent.change(screen.getByLabelText('com_library_brief_question'), {
      target: { value: ' What about sleep? ' },
    });
    expect(run).toBeDisabled();

    fireEvent.click(screen.getByLabelText('Sleep and health'));
    expect(run).toBeEnabled();
    fireEvent.click(run);

    expect(mockCreate).toHaveBeenCalledWith({
      documentIds: ['doc-a'],
      question: 'What about sleep?',
    });
  });

  it('sends the chosen language without translating the question', () => {
    renderView();
    fireEvent.change(screen.getByLabelText('com_library_brief_question'), {
      target: { value: 'What about sleep?' },
    });
    fireEvent.click(screen.getByLabelText('Sleep and health'));
    fireEvent.click(screen.getByRole('button', { name: 'com_library_brief_language_vi' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_library_brief_run' }));

    expect(mockCreate).toHaveBeenCalledWith({
      documentIds: ['doc-a'],
      question: 'What about sleep?',
      language: 'vi',
    });
  });

  it('selects the brief it just created', () => {
    renderView();
    fireEvent.change(screen.getByLabelText('com_library_brief_question'), {
      target: { value: 'What about sleep?' },
    });
    fireEvent.click(screen.getByLabelText('Sleep and health'));
    fireEvent.click(screen.getByRole('button', { name: 'com_library_brief_run' }));
    createOptions.onSuccess?.({ brief: BRIEF });

    const frame = screen.getByTitle('What do my sources say about sleep?');
    expect(frame.getAttribute('srcDoc')).toContain('Sleep');
  });

  it('shows a ready brief and switches to its Markdown', () => {
    mockBriefs = { data: { briefs: [BRIEF] } };
    renderView();
    fireEvent.click(screen.getByRole('button', { name: /What do my sources say about sleep\?/ }));

    expect(screen.getByTitle('What do my sources say about sleep?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_library_brief_show_markdown' }));
    expect(screen.getByText(/Based on 1 saved source/)).toBeInTheDocument();
  });
});
