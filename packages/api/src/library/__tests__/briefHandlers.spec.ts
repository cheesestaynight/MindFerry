import type { Response } from 'express';
import type { ServerRequest } from '../../types/http';
import type { LibraryTextGenerator } from '../llm';
import { createFakeLibraryMethods } from './helpers/fakeLibraryMethods';
import { createLibraryService } from '../service';
import { createLibraryHandlers } from '../routes';
import { LibraryModelError } from '../llm';

const user = 'u1';

const TEXT = [
  'Sleep researchers agree that adults need seven to nine hours of sleep each night for good health.',
  'Walking thirty minutes a day lowers blood pressure and improves mood in most adults.',
  'A Mediterranean eating pattern, rich in vegetables, beans, olive oil and fish, is linked to longer life.',
].join(' ');
const BODY = Array(8).fill(TEXT).join(' ');

const DRAFT = [
  '# Staying Healthy',
  '',
  '## Main conclusion',
  '',
  'Health rests on sleep, movement and food. [1]',
  '',
  '## Findings',
  '',
  'Sleep researchers agree that adults need seven to nine hours of sleep each night for good health. [1]',
  '',
  'Walking thirty minutes a day lowers blood pressure and improves mood in most adults. [1]',
  '',
  'A Mediterranean eating pattern, rich in vegetables, beans, olive oil and fish, is linked to longer life. [1]',
  '',
  '## Disagreements and gaps',
  '',
  'No disagreement was found between the sources.',
  '',
  '## Open questions',
  '',
  'How much sleep is enough for older adults? [1]',
  '',
  '## Sources',
  '',
  '1. About sleep',
].join('\n');

function stubGenerator() {
  const calls: Array<{ endpoint: string; model: string; feature?: string; maxTokens?: number }> =
    [];
  const generateText = (async (
    _req: unknown,
    request: {
      endpoint: string;
      model: string;
      prompt: string;
      feature?: string;
      maxTokens?: number;
    },
  ) => {
    calls.push({
      endpoint: request.endpoint,
      model: request.model,
      feature: request.feature,
      maxTokens: request.maxTokens,
    });
    if (request.prompt.includes('Extract what matters')) {
      return JSON.stringify({
        quotes: [
          {
            text: 'Sleep researchers agree that adults need seven to nine hours of sleep each night for good health.',
            location: '1',
          },
          {
            text: 'Walking thirty minutes a day lowers blood pressure and improves mood in most adults.',
            location: '1',
          },
          {
            text: 'A Mediterranean eating pattern, rich in vegetables, beans, olive oil and fish, is linked to longer life.',
            location: '1',
          },
        ],
        claims: ['Health rests on sleep, movement and food.'],
      });
    }
    return DRAFT;
  }) as unknown as LibraryTextGenerator;
  return { generateText, calls };
}

async function setup(generateText?: LibraryTextGenerator) {
  const fake = createFakeLibraryMethods();
  const saved = await fake.methods.saveLibraryDocument(user, {
    urlKey: 'k',
    normalizedUrl: 'https://example.test/k',
    title: 'About sleep',
    siteName: 'example.test',
    contentHtml: `<p>${BODY}</p>`,
    text: BODY,
    contentHash: 'a'.repeat(64),
    wordCount: 600,
    readingMinutes: 3,
    fetchedAt: new Date('2026-11-20T12:00:00Z'),
    tags: [],
    location: 'inbox',
  });
  const service = createLibraryService({ methods: fake.methods });
  return { id: saved.document.id, handlers: createLibraryHandlers({ service, generateText }) };
}

function reply() {
  const out = { status: 0, body: undefined as unknown };
  const response = {
    status(code: number) {
      out.status = code;
      return response;
    },
    json(body: unknown) {
      out.body = body;
      return response;
    },
    end() {
      return response;
    },
  } as unknown as Response;
  return { response, out };
}

const req = (body: unknown, brief: { enabled: boolean } = { enabled: true }) =>
  ({
    user: { id: user },
    config: { contextHub: { enabled: false, library: { enabled: true, brief } } },
    body,
    query: {},
    params: {},
  }) as unknown as ServerRequest;

const reqFor = (id: string) =>
  ({
    user: { id: user },
    config: {
      contextHub: { enabled: false, library: { enabled: true, brief: { enabled: true } } },
    },
    body: {},
    query: {},
    params: { id },
  }) as unknown as ServerRequest;

describe('brief handlers', () => {
  it('returns 404 when briefs are disabled', async () => {
    const { generateText } = stubGenerator();
    const { handlers, id } = await setup(generateText);
    const out = reply();
    await handlers.brief(
      req({ documentIds: [id], question: 'What about sleep?' }, { enabled: false }),
      out.response,
    );
    expect(out.out.status).toBe(404);
  });

  it('returns 400 for an empty question or no documents', async () => {
    const { generateText } = stubGenerator();
    const { handlers, id } = await setup(generateText);
    const empty = reply();
    await handlers.brief(req({ documentIds: [id], question: '  ' }), empty.response);
    expect(empty.out.status).toBe(400);
    const none = reply();
    await handlers.brief(req({ documentIds: [], question: 'What about sleep?' }), none.response);
    expect(none.out.status).toBe(400);
  });

  it('returns 404 when none of the documents can be found', async () => {
    const { generateText } = stubGenerator();
    const { handlers } = await setup(generateText);
    const out = reply();
    await handlers.brief(
      req({ documentIds: ['missing'], question: 'What about sleep?' }),
      out.response,
    );
    expect(out.out.status).toBe(404);
  });

  it('writes a ready brief with the pinned Haiku model and stores it', async () => {
    const { generateText, calls } = stubGenerator();
    const { handlers, id } = await setup(generateText);
    const out = reply();
    await handlers.brief(
      req({ documentIds: [id], question: 'What do my saved sources say about staying healthy?' }),
      out.response,
    );
    expect(out.out.status).toBe(200);
    const brief = (
      out.out.body as {
        brief: {
          id: string;
          status: string;
          markdown: string | null;
          html: string | null;
          sourcesUsed: number;
          wordCount: number;
          costUsd: number;
        };
      }
    ).brief;
    expect(brief.status).toBe('ready');
    expect(brief.markdown).toContain('## Findings');
    expect(brief.markdown).toContain('Sleep researchers agree');
    expect(brief.html).toContain('<html lang="en">');
    expect(brief.sourcesUsed).toBe(1);
    expect(brief.wordCount).toBeGreaterThan(0);
    expect(typeof brief.costUsd).toBe('number');
    for (const call of calls) {
      expect(call.endpoint).toBe('anthropic');
      expect(call.model).toBe('claude-haiku-4-5-20251001');
      expect(call.model).not.toBe('auto');
      expect(call.feature).toBe('brief');
    }
    const listed = reply();
    await handlers.listBriefs(req({}), listed.response);
    expect(listed.out.status).toBe(200);
    const briefs = (listed.out.body as { briefs: { id: string }[] }).briefs;
    expect(briefs.map((entry) => entry.id)).toContain(brief.id);
  });

  it('lists the brief as running while generation is still in flight', async () => {
    const { generateText: base } = stubGenerator();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const generateText = (async (reqArg: never, requestArg: never) => {
      await gate;
      return base(reqArg, requestArg);
    }) as unknown as LibraryTextGenerator;
    const { handlers, id } = await setup(generateText);
    const out = reply();
    const started = handlers.brief(
      req({ documentIds: [id], question: 'What about sleep?' }),
      out.response,
    );
    // The record is stored as running before the first model call, so a list
    // fetch while that call is gated already sees it.
    let listed: { briefs: { status: string }[] } = { briefs: [] };
    for (let i = 0; i < 20 && listed.briefs.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      const probe = reply();
      await handlers.listBriefs(req({}), probe.response);
      listed = probe.out.body as { briefs: { status: string }[] };
    }
    expect(listed.briefs).toHaveLength(1);
    expect(listed.briefs[0].status).toBe('running');
    release();
    await started;
    expect(out.out.status).toBe(200);
  });

  it('returns 429 when the model reports the cost cap', async () => {
    const failing = (async () => {
      throw new LibraryModelError('quota_exceeded', 'The AI cost limit has been reached');
    }) as unknown as LibraryTextGenerator;
    const { handlers, id } = await setup(failing);
    const out = reply();
    await handlers.brief(req({ documentIds: [id], question: 'What about sleep?' }), out.response);
    expect(out.out.status).toBe(429);
    expect(out.out.body).toMatchObject({ error: { code: 'quota_exceeded' } });
  });

  it('stores the brief as failed when generation hits the cost cap', async () => {
    const failing = (async () => {
      throw new LibraryModelError('quota_exceeded', 'The AI cost limit has been reached');
    }) as unknown as LibraryTextGenerator;
    const { handlers, id } = await setup(failing);
    const out = reply();
    await handlers.brief(req({ documentIds: [id], question: 'What about sleep?' }), out.response);
    expect(out.out.status).toBe(429);
    const listed = reply();
    await handlers.listBriefs(req({}), listed.response);
    const briefs = (listed.out.body as { briefs: { status: string; error: string | null }[] })
      .briefs;
    expect(briefs).toHaveLength(1);
    expect(briefs[0].status).toBe('failed');
    expect(briefs[0].error).toContain('AI cost limit');
  });

  it('returns one brief by id, and 404 for a missing one', async () => {
    const { generateText } = stubGenerator();
    const { handlers, id } = await setup(generateText);
    const created = reply();
    await handlers.brief(
      req({ documentIds: [id], question: 'What about sleep?' }),
      created.response,
    );
    expect(created.out.status).toBe(200);
    const briefId = (created.out.body as { brief: { id: string } }).brief.id;
    const found = reply();
    await handlers.getBrief(reqFor(briefId), found.response);
    expect(found.out.status).toBe(200);
    expect((found.out.body as { brief: { id: string } }).brief.id).toBe(briefId);
    const missing = reply();
    await handlers.getBrief(reqFor('missing'), missing.response);
    expect(missing.out.status).toBe(404);
  });

  it("deletes the asker's own brief, and 404s for a missing or foreign one", async () => {
    const { generateText } = stubGenerator();
    const { handlers, id } = await setup(generateText);
    const created = reply();
    await handlers.brief(
      req({ documentIds: [id], question: 'What about sleep?' }),
      created.response,
    );
    expect(created.out.status).toBe(200);
    const briefId = (created.out.body as { brief: { id: string } }).brief.id;

    const foreign = reply();
    await handlers.deleteBrief(
      { ...reqFor(briefId), user: { id: 'u2' } } as unknown as ServerRequest,
      foreign.response,
    );
    expect(foreign.out.status).toBe(404);

    const removed = reply();
    await handlers.deleteBrief(reqFor(briefId), removed.response);
    expect(removed.out.status).toBe(204);
    const listed = reply();
    await handlers.listBriefs(req({}), listed.response);
    expect(
      (listed.out.body as { briefs: { id: string }[] }).briefs.map((entry) => entry.id),
    ).not.toContain(briefId);

    const missing = reply();
    await handlers.deleteBrief(reqFor('missing'), missing.response);
    expect(missing.out.status).toBe(404);
  });
});
