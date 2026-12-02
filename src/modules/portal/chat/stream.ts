import type { PermissionView } from '../../../core/gateway/types.ts';
import type { ChatLiveEvent } from '../../../core/live.ts';
import type { Logger } from '../../../core/logger.ts';
import type { SseMessage } from '../../../core/web/sse.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import type { Viewer } from '../../bridge/access.ts';
import type { ChatDeleteEvent, ChatMessageEvent, ChatReactionEvent } from '../api/types.ts';
import type { ChatReader } from './reader.ts';

export const REPLAY_MAX = 200;

/** A change of the chat rendered once; `names` holds every channel name, each session keeps the ones it may see. */
interface Rendered {
  event: string;
  id?: string;
  data: string;
  channelId: string;
  message?: ChatMessageEvent;
}

interface RenderedEvent {
  view: PermissionView;
  items: Rendered[];
}

export interface StreamDeps {
  reader: ChatReader;
  bridge: BridgeServices;
  logger: Logger;
}

const INVALIDATE_CHAT: SseMessage = { event: 'invalidate', data: JSON.stringify({ groups: ['chat'] }) };

/** The events of the chat for the streams: each change is read and rendered once for every tab. */
export class ChatStream {
  private readonly rendered = new WeakMap<ChatLiveEvent, Promise<RenderedEvent | null>>();
  private readonly deps: StreamDeps;

  constructor(deps: StreamDeps) {
    this.deps = deps;
  }

  /**
   * The messages of an event for one viewer. The database is read once per event, whatever the number of open
   * streams; the permission view is the one of the moment, so a channel an overwrite just took away is not sent
   * (no I/O here: only the permission algorithm runs per session). A render that failed is one warning, and the
   * tabs read the chat again.
   */
  async messagesFor(event: ChatLiveEvent, viewer: Viewer): Promise<SseMessage[]> {
    let promise = this.rendered.get(event);
    if (!promise) {
      promise = this.render(event).catch((err: unknown) => {
        this.deps.logger.warn({ err, type: event.type }, 'chat stream event not rendered');
        return null;
      });
      this.rendered.set(event, promise);
    }
    const done = await promise;
    if (done === null) return [INVALIDATE_CHAT];
    const { access } = this.deps.bridge;
    if (!access.canView(done.view, viewer, event.channelId)) return [];
    return done.items.map((r) => this.forViewer(r, done.view, viewer));
  }

  private forViewer(r: Rendered, view: PermissionView, viewer: Viewer): SseMessage {
    const out =
      r.id === undefined ? { event: r.event, data: r.data } : { event: r.event, data: r.data, id: r.id };
    if (r.message === undefined) return out;
    const channels = r.message.names.channels;
    const ids = Object.keys(channels);
    const { access } = this.deps.bridge;
    if (ids.every((id) => access.canView(view, viewer, id))) return out;
    const kept = Object.fromEntries(
      Object.entries(channels).filter(([id]) => access.canView(view, viewer, id)),
    );
    const names = { ...r.message.names, channels: kept };
    return { ...out, data: JSON.stringify({ ...r.message, names } satisfies ChatMessageEvent) };
  }

  private async render(event: ChatLiveEvent): Promise<RenderedEvent> {
    const id = String(event.messageId);
    if (event.type === 'delete') {
      const data = JSON.stringify({ channelId: event.channelId, id } satisfies ChatDeleteEvent);
      return {
        view: await this.deps.bridge.deps.gateway().permissionView(),
        items: [{ event: 'chat.delete', data, channelId: event.channelId }],
      };
    }
    const row = await this.deps.bridge.repo.message(event.messageId);
    const none = async (): Promise<RenderedEvent> => ({
      view: await this.deps.bridge.deps.gateway().permissionView(),
      items: [],
    });
    if (!row) return none();
    const { messages, names, view } = await this.deps.reader.render([row], null);
    const message = messages[0];
    if (!message) return none();
    const channelId = row.channelId;
    if (event.type === 'reaction') {
      const data = JSON.stringify({
        channelId,
        id,
        reactions: message.reactions,
      } satisfies ChatReactionEvent);
      return { view, items: [{ event: 'chat.reaction', data, channelId }] };
    }
    const body: ChatMessageEvent = { message, names };
    const data = JSON.stringify(body);
    // The id of the stream only for a message everyone sees.
    if (event.type === 'message' && row.status === 'sent')
      return { view, items: [{ event: 'chat.message', data, id, channelId, message: body }] };
    return {
      view,
      items: [
        { event: event.type === 'message' ? 'chat.message' : 'chat.edit', data, channelId, message: body },
      ],
    };
  }

  /** What a tab missed (Last-Event-ID): the new messages, then `invalidate` of the chat for the edits and deletions. */
  async replay(viewer: Viewer, channels: ReadonlySet<string>, afterId: number): Promise<SseMessage[]> {
    const { access, repo } = this.deps.bridge;
    const rows = await repo.after([...channels], afterId, viewer.identityId, REPLAY_MAX);
    const { messages, names, view } = await this.deps.reader.render(rows, null);
    const seen = (id: string) => access.canView(view, viewer, id);
    const own = {
      ...names,
      channels: Object.fromEntries(Object.entries(names.channels).filter(([id]) => seen(id))),
    };
    return [
      ...messages
        .filter((message) => seen(message.channelId))
        .map((message) => ({
          event: 'chat.message',
          data: JSON.stringify({ message, names: own } satisfies ChatMessageEvent),
          ...(message.status === 'sent' && { id: message.id }),
        })),
      INVALIDATE_CHAT,
    ];
  }
}
