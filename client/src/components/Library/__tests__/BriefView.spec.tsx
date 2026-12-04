import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { mockClient } from 'test/libraryMocks';

const mockCreate = jest.fn();
const mockDelete = jest.fn();
const mockToast = jest.fn();
let mockCreateLoading = false;
let mockCreateVariables: { documentIds: string[]; question: string } | undefined;
let mockDocuments: { data?: { documents: { id: string; title: string }[] }; isLoading?: boolean } =
  {};
type BriefFixture = Omit<typeof BRIEF, 'status' | 'markdown' | 'html'> & {
  status: 'ready' | 'running' | 'failed';
  markdown: string | null;
  html: string | null;
};
let mockBriefs: { data?: { briefs: BriefFixture[] }; isLoading?: boolean } = {};
let createOptions: {
  onSuccess?: (data: { brief: typeof BRIEF }) => void;
  onError?: (error: unknown) => void;
} = {};
let deleteOptions: {
  onSuccess?: (data: void, id: string) => void;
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
    return { mutate: mockCreate, isLoading: mockCreateLoading, variables: mockCreateVariables };
  },
  useDeleteLibraryBriefMutation: (options: typeof deleteOptions) => {
    deleteOptions = options;
    return { mutate: mockDelete, isLoading: false };
  },
}));

import BriefView from '../BriefView';

const renderView = () => render(<BriefView />, { wrapper: MemoryRouter });

beforeEach(() => {
  mockDocuments = { data: { documents: DOCS } };
  mockBriefs = { data: { briefs: [] } };
  mockCreateLoading = false;
  mockCreateVariables = undefined;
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
    const { rerender } = renderView();
    fireEvent.change(screen.getByLabelText('com_library_brief_question'), {
      target: { value: 'What about sleep?' },
    });
    fireEvent.click(screen.getByLabelText('Sleep and health'));
    fireEvent.click(screen.getByRole('button', { name: 'com_library_brief_run' }));
    createOptions.onSuccess?.({ brief: BRIEF });
    // The list is the source of truth for what can be selected: the created
    // brief only becomes selectable once the refetch brings it into the list.
    mockBriefs = { data: { briefs: [BRIEF] } };
    rerender(<BriefView />);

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

  it('does not flash the empty states while the lists are still loading', () => {
    mockDocuments = { isLoading: true };
    mockBriefs = { isLoading: true };
    renderView();

    expect(screen.queryByText('com_library_brief_empty')).not.toBeInTheDocument();
    expect(screen.queryByText('com_library_brief_no_documents')).not.toBeInTheDocument();
    expect(screen.getAllByText('com_ui_loading').length).toBeGreaterThan(0);
  });

  it('shows a running brief as generating in the list without selecting it', () => {
    const running = {
      ...BRIEF,
      id: 'brief-2',
      status: 'running' as const,
      markdown: null,
      html: null,
      // A running brief only reads as generating while it is fresh; the
      // fixture date is from the original brief and would count as stale.
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mockBriefs = { data: { briefs: [running] } };
    renderView();

    expect(screen.getByText('com_library_brief_running')).toBeInTheDocument();
    expect(screen.queryByTitle('What do my sources say about sleep?')).not.toBeInTheDocument();
  });

  it('shows a generating row at once while the brief is being created', () => {
    mockCreateLoading = true;
    mockCreateVariables = { documentIds: ['doc-a'], question: 'What about sleep?' };
    renderView();

    expect(screen.getByText('What about sleep?')).toBeInTheDocument();
    expect(screen.getByText('com_library_brief_running')).toBeInTheDocument();
    expect(screen.queryByText('com_library_brief_empty')).not.toBeInTheDocument();
  });

  it('does not duplicate the generating row once the running brief is listed', () => {
    mockCreateLoading = true;
    mockCreateVariables = { documentIds: ['doc-a'], question: 'What about sleep?' };
    mockBriefs = {
      data: {
        briefs: [
          {
            ...BRIEF,
            id: 'brief-2',
            question: 'What about sleep?',
            status: 'running' as const,
            markdown: null,
            html: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
      },
    };
    renderView();

    expect(screen.getAllByText('com_library_brief_running')).toHaveLength(1);
  });

  it('reads a long-running brief as failed instead of spinning forever', () => {
    const stale = {
      ...BRIEF,
      id: 'brief-2',
      status: 'running' as const,
      markdown: null,
      html: null,
      createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    };
    mockBriefs = { data: { briefs: [stale] } };
    renderView();

    expect(screen.queryByText('com_library_brief_running')).not.toBeInTheDocument();
    expect(screen.getByText(/com_library_brief_failed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /What do my sources say about sleep\?/ }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('deletes a brief only after a confirm click, and clears the selection', () => {
    mockBriefs = { data: { briefs: [BRIEF] } };
    renderView();
    fireEvent.click(screen.getByRole('button', { name: /What do my sources say about sleep\?/ }));
    expect(screen.getByTitle('What do my sources say about sleep?')).toBeInTheDocument();

    const deleteButton = screen.getByTestId('library-brief-delete-brief-1');
    fireEvent.click(deleteButton);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(deleteButton).toHaveTextContent('com_library_brief_delete_confirm');

    fireEvent.click(deleteButton);
    expect(mockDelete).toHaveBeenCalledWith('brief-1');
    act(() => {
      deleteOptions.onSuccess?.(undefined, 'brief-1');
    });
    expect(screen.queryByTitle('What do my sources say about sleep?')).not.toBeInTheDocument();
  });
});
