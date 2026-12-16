/**
 * The frontend side of the events API: the event client, `watch()` support for ViewSets, lists that follow
 * a ViewSet's changes and the polling ladder the client schedules its polls with.
 */

export type {
  EventAxiosLike,
  EventClient,
  EventClientOptions,
  EventDefinition,
  EventHandlers,
  EventMeta,
  EventPeerLike,
  EventPeerSource,
  EventStreamHandler,
  EventStreamLike,
  EventSubscription,
} from './client';
export {
  attachEvents,
  createEventClient,
  DEFAULT_CHECK_INTERVAL_MS,
  defineEvent,
  eventsOf,
  handleEventStream,
} from './client';

export type { Change, FetchRows, KeyOf, RecordOf, RecordsChanged, ViewSetWatch, WatchOptions } from './changes';
export { applyChanges, RECORDS_CHANGED } from './changes';

export type {
  FollowedPage,
  FollowedRecords,
  FollowPageOptions,
  FollowPageSource,
  FollowRecordsOptions,
  FollowRecordsSource,
} from './follow';
export { followPage, followRecords } from './follow';

export type { Draw, PollLadderState, PollSettings } from './poll';
export { DEFAULT_POLL_SETTINGS, jitterMultiplier, ladderInterval, nextDelay, PollLadder } from './poll';
