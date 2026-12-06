import type {
  Writer,
  WritingAnswer,
  WritingCall,
  WritingRequest,
  WritingResult,
} from '../../src/adapters/writing.ts';
import { usage } from './fakeTranslator.ts';

/** The draft a FakeWriter writes unless told otherwise: the notes in the post, one question for a new post. */
export function defaultAnswer(req: WritingRequest): WritingAnswer {
  if (req.kind === 'create') {
    const title = req.title ?? 'Bear Trap tips';
    return {
      kind: 'create',
      title,
      tagIds: req.tags.slice(0, 1).map((t) => t.id),
      messages: [`# ${title}\n${req.notes}`],
      questions: ['At what time does it start?'],
    };
  }
  const last = req.post.length - 1;
  return {
    kind: 'update',
    messages: req.post.map((m, i) => (i === last ? `${m}\n\n${req.notes}` : m)),
    changes: ['Added the notes at the end.'],
    questions: [],
  };
}

/** A Writer for the tests: answers from `queue` first, else `defaultAnswer`; keeps every request in `calls`. */
export class FakeWriter implements Writer {
  readonly calls: { req: WritingRequest; call: WritingCall }[] = [];
  readonly queue: (WritingResult | Promise<WritingResult>)[] = [];

  async write(req: WritingRequest, call: WritingCall): Promise<WritingResult> {
    this.calls.push({ req, call });
    const next = this.queue.shift();
    if (next) return next;
    return { kind: 'written', answer: defaultAnswer(req), usage: usage(0.01, call.model) };
  }
}
