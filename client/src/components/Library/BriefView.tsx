import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button, Input, Spinner, useToastContext } from '@librechat/client';
import type { TranslationKeys } from '~/hooks';
import {
  useCreateLibraryBriefMutation,
  useDeleteLibraryBriefMutation,
  useLibraryBriefsQuery,
  useLibraryDocumentsQuery,
} from '~/data-provider';
import { NotificationSeverity } from '~/common';
import { libraryErrorKey } from './errors';
import { useLocalize } from '~/hooks';

const MAX_BRIEF_SOURCES = 12;
const PICKER_LIMIT = 100;
/** A brief still marked running this long after it was created cannot be a
 * live generation: generation is at most 13 LLM calls, so the server died
 * mid-run or the completion update was lost. The row reads as failed
 * instead of spinning forever. */
const BRIEF_RUNNING_STALE_MS = 15 * 60 * 1000;

function isBriefRunningStale(brief: { status: string; createdAt: string }): boolean {
  return (
    brief.status === 'running' &&
    Date.now() - new Date(brief.createdAt).getTime() > BRIEF_RUNNING_STALE_MS
  );
}

type BriefLanguageChoice = 'auto' | 'vi' | 'en';

const LANGUAGE_CHOICES: {
  choice: BriefLanguageChoice;
  label: TranslationKeys;
}[] = [
  { choice: 'auto', label: 'com_library_brief_language_auto' },
  { choice: 'vi', label: 'com_library_brief_language_vi' },
  { choice: 'en', label: 'com_library_brief_language_en' },
];

export default function BriefView() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const [question, setQuestion] = useState('');
  const [language, setLanguage] = useState<BriefLanguageChoice>('auto');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedBriefId, setSelectedBriefId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [showMarkdown, setShowMarkdown] = useState(false);
  const printRef = useRef<HTMLIFrameElement>(null);

  const documents = useLibraryDocumentsQuery({ limit: PICKER_LIMIT });
  const create = useCreateLibraryBriefMutation({
    onSuccess: ({ brief }) => setSelectedBriefId(brief.id),
    onError: (error) =>
      showToast({
        message: localize(libraryErrorKey(error, 'com_library_brief_error')),
        status: NotificationSeverity.ERROR,
      }),
  });
  // A running brief finishes server-side, so the list polls until none is left
  // running instead of waiting for a hand reload to show the finished brief.
  // The poll also runs while a create is in flight: the record is stored as
  // running before generation starts, but the list only learns about it from
  // a refetch, and the create call itself does not return until generation
  // finishes -- without this the running row never appears.
  const briefs = useLibraryBriefsQuery({
    refetchInterval: (data) =>
      create.isLoading ||
      (data?.briefs.some((brief) => brief.status === 'running' && !isBriefRunningStale(brief)) ??
        false)
        ? 5000
        : false,
  });
  const remove = useDeleteLibraryBriefMutation({
    onSuccess: (_data, id) => {
      setConfirmingDeleteId(null);
      setSelectedBriefId((current) => (current === id ? null : current));
    },
    onError: (error) =>
      showToast({
        message: localize(libraryErrorKey(error, 'com_library_brief_delete_error')),
        status: NotificationSeverity.ERROR,
      }),
  });

  const docs = documents.data?.documents ?? [];
  const list = briefs.data?.briefs ?? [];
  const selected = list.find((brief) => brief.id === selectedBriefId) ?? null;
  const trimmed = question.trim();
  const ready = trimmed.length > 0 && selectedIds.length > 0 && !create.isLoading;
  const hasLiveRunning = list.some(
    (brief) => brief.status === 'running' && !isBriefRunningStale(brief),
  );
  // While the create call is in flight the server has already stored the
  // brief as running, but the list has not refetched yet. Show the
  // generating row at once from the submitted question; the poll above
  // replaces it with the real record as soon as the refetch lands.
  const pendingQuestion = create.isLoading ? (create.variables?.question ?? trimmed) : null;
  const showPendingRow = pendingQuestion != null && pendingQuestion.length > 0 && !hasLiveRunning;

  const toggleId = (id: string) => {
    setSelectedIds((current) => {
      if (current.includes(id)) {
        return current.filter((entry) => entry !== id);
      }
      if (current.length >= MAX_BRIEF_SOURCES) {
        return current;
      }
      return [...current, id];
    });
  };

  const submit = () => {
    if (!ready) {
      return;
    }
    create.mutate({
      documentIds: selectedIds,
      question: trimmed,
      ...(language === 'auto' ? {} : { language }),
    });
  };

  const printSelected = () => {
    printRef.current?.contentWindow?.print();
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <Link to="/library" className="text-text-secondary flex items-center gap-1 text-sm">
        <ArrowLeft className="h-4 w-4" />
        {localize('com_library_brief_back')}
      </Link>
      <h1 className="text-xl font-semibold">{localize('com_library_brief_title')}</h1>
      <p className="text-text-secondary text-sm">{localize('com_library_brief_hint')}</p>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          value={question}
          maxLength={1000}
          onChange={(event) => setQuestion(event.target.value)}
          aria-label={localize('com_library_brief_question')}
          placeholder={localize('com_library_brief_question_placeholder')}
        />
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={localize('com_library_brief_language')}
        >
          {LANGUAGE_CHOICES.map((entry) => (
            <Button
              key={entry.choice}
              type="button"
              size="sm"
              variant="outline-toggle"
              aria-pressed={language === entry.choice}
              onClick={() => setLanguage(entry.choice)}
            >
              {localize(entry.label)}
            </Button>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">
            {localize('com_library_brief_documents')} ({selectedIds.length}/{MAX_BRIEF_SOURCES})
          </p>
          <p className="text-text-secondary text-xs">
            {localize('com_library_brief_documents_hint')}
          </p>
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border p-2">
            {documents.isLoading && (
              <p role="status" className="text-text-secondary flex items-center gap-2 text-sm">
                <Spinner className="h-4 w-4" />
                {localize('com_ui_loading')}
              </p>
            )}
            {docs.map((doc) => (
              <label key={doc.id} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selectedIds.includes(doc.id)}
                  onChange={() => toggleId(doc.id)}
                />
                <span className="truncate">{doc.title}</span>
              </label>
            ))}
            {docs.length === 0 && !documents.isLoading && (
              <p className="text-text-secondary text-sm">
                {localize('com_library_brief_no_documents')}
              </p>
            )}
          </div>
        </div>
        <div>
          <Button type="submit" disabled={!ready}>
            {create.isLoading && <Spinner className="mr-1.5 h-4 w-4" />}
            {localize('com_library_brief_run')}
          </Button>
        </div>
      </form>
      <p className="text-text-secondary text-xs">{localize('com_library_brief_note')}</p>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{localize('com_library_brief_list_title')}</h2>
        {briefs.isLoading && (
          <p role="status" className="text-text-secondary flex items-center gap-2 text-sm">
            <Spinner className="h-4 w-4" />
            {localize('com_ui_loading')}
          </p>
        )}
        {list.length === 0 && !briefs.isLoading && !showPendingRow && (
          <p className="text-text-secondary text-sm">{localize('com_library_brief_empty')}</p>
        )}
        {showPendingRow && (
          <div role="status" className="flex items-stretch gap-2 rounded-md border">
            <div className="min-w-0 flex-1 p-3 text-left">
              <span className="block truncate text-sm font-medium">{pendingQuestion}</span>
              <span className="text-text-secondary block text-xs">
                <span className="inline-flex items-center gap-1">
                  <Spinner className="h-3 w-3" />
                  {localize('com_library_brief_running')}
                </span>
              </span>
            </div>
          </div>
        )}
        {list.map((brief) => (
          <div key={brief.id} className="flex items-stretch gap-2 rounded-md border">
            <button
              type="button"
              onClick={() => setSelectedBriefId(brief.id)}
              aria-pressed={selectedBriefId === brief.id}
              className="min-w-0 flex-1 p-3 text-left"
            >
              <span className="block truncate text-sm font-medium">{brief.question}</span>
              <span className="text-text-secondary block text-xs">
                {new Date(brief.createdAt).toLocaleString()}
                {brief.status === 'running' && !isBriefRunningStale(brief) && (
                  <>
                    {' · '}
                    <span role="status" className="inline-flex items-center gap-1">
                      <Spinner className="h-3 w-3" />
                      {localize('com_library_brief_running')}
                    </span>
                  </>
                )}
                {isBriefRunningStale(brief) && ` · ${localize('com_library_brief_failed')}`}
                {brief.status === 'failed' && ` · ${localize('com_library_brief_failed')}`}
                {brief.status === 'ready' &&
                  ` · ${brief.sourcesUsed} ${localize('com_library_brief_sources')} · ${brief.wordCount} ${localize('com_library_brief_words')} · $${brief.costUsd.toFixed(4)}`}
              </span>
            </button>
            <Button
              type="button"
              size="sm"
              variant={confirmingDeleteId === brief.id ? 'destructive' : 'outline'}
              disabled={remove.isLoading}
              onClick={() => {
                if (confirmingDeleteId === brief.id) {
                  remove.mutate(brief.id);
                } else {
                  setConfirmingDeleteId(brief.id);
                }
              }}
              aria-label={localize('com_library_brief_delete')}
              data-testid={`library-brief-delete-${brief.id}`}
              className="m-2 shrink-0 self-center"
            >
              {localize(
                confirmingDeleteId === brief.id
                  ? 'com_library_brief_delete_confirm'
                  : 'com_library_brief_delete',
              )}
            </Button>
          </div>
        ))}
      </section>
      {selected && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{selected.question}</h2>
          {(selected.status === 'failed' || isBriefRunningStale(selected)) && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_library_brief_failed')} {selected.error ?? ''}
            </p>
          )}
          {selected.status === 'running' && !isBriefRunningStale(selected) && (
            <p role="status" className="flex items-center gap-2 text-sm">
              <Spinner className="h-4 w-4" />
              {localize('com_library_brief_running')}
            </p>
          )}
          {selected.status === 'ready' && selected.html && (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline-toggle"
                  aria-pressed={!showMarkdown}
                  onClick={() => setShowMarkdown(false)}
                >
                  {localize('com_library_brief_show_html')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline-toggle"
                  aria-pressed={showMarkdown}
                  onClick={() => setShowMarkdown(true)}
                >
                  {localize('com_library_brief_show_markdown')}
                </Button>
                {!showMarkdown && (
                  <Button type="button" size="sm" variant="outline" onClick={printSelected}>
                    {localize('com_library_brief_print')}
                  </Button>
                )}
              </div>
              {showMarkdown ? (
                <pre className="rounded-md border p-4 font-mono text-sm break-words whitespace-pre-wrap">
                  {selected.markdown ?? ''}
                </pre>
              ) : (
                <iframe
                  ref={printRef}
                  srcDoc={selected.html}
                  title={selected.question}
                  sandbox="allow-modals"
                  className="h-[70vh] w-full rounded-md border"
                />
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
