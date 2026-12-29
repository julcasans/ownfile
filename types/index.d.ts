export type ProviderId = 'google' | 'onedrive' | 'dropbox';
export type ErrorCode =
  | 'unreachable' | 'access_rejected' | 'busy' | 'quota_full' | 'provider_error'
  | 'read_failed' | 'write_failed' | 'no_version' | 'invalid_version' | 'invalid_json' | 'conflict'
  | 'not_connected' | 'renew_offline' | 'not_configured' | 'renew_unreachable' | 'renew_failed'
  | 'sign_in_timeout' | 'sign_in_failed';
export type MessageCode = Exclude<ErrorCode, 'sign_in_failed'> | 'connection_lost' | 'history_google' | 'history_onedrive' | 'history_dropbox';
export type Message = string | ((params: Record<string, string | number>) => string);

export class StorageError extends Error {
  readonly code: ErrorCode;
  /** The HTTP status, or 0 when there was no answer. */
  readonly status: number;
}
export class NotConnectedError extends StorageError {}

export interface ClientOptions<Data extends object, Change, Result = unknown> {
  /** Lower-case letters, digits and dashes. Names what the app keeps in the browser and its mark in Google Drive: never change it once the app has users. */
  appId: string;
  /** The folder in Google Drive. In OneDrive and Dropbox the folder has the name registered with them, which should be the same. */
  folder: string;
  /** The file name, such as "data.json". */
  file: string;
  /** New, empty data, for a user with no file yet. */
  empty: () => Data;
  /** Checks what was read, and returns it (or a clean copy). It must throw if the file is not the app's, so it is never overwritten. */
  validate?: (data: any) => Data | void;
  /**
   * Applies a change to `data` in place; what it returns is the `result` of `save`. It may run more than once.
   * With `repair`, the change may be there already: then it must leave the data as it is, and not throw.
   */
  applyChange: (data: Data, change: Change, options: { repair: boolean }) => Result;
  /** The providers to offer, in order. All three by default. */
  providers?: ProviderId[];
  /** Where the broker is. "/auth" by default. */
  authPath?: string;
  /** "en" (default) or "es", or a function that returns it. */
  language?: string | (() => string);
  /** Texts of the app instead of the package's, by code. */
  messages?: Partial<Record<MessageCode, Message>>;
  /** The value that marks the file in Google Drive. "file" by default. */
  driveFileMark?: string;
}

export interface Provider {
  id: ProviderId;
  name: string;
  /** Whether disconnecting also withdraws the app's access at the provider. */
  revokes: boolean;
  /** Where the user can withdraw it, when `revokes` is false. */
  manageUrl: string | null;
  /** Tells the user how to find earlier versions of the file. */
  history: string;
}

export interface Checked<Data, Change> {
  /** The file as it is now, or null if there was nothing to check. */
  data: (Data & { writes?: string[] }) | null;
  /** Changes that another browser had overwritten, and are saved again. */
  repaired: Change[];
  /** Changes that another browser had overwritten, and no longer apply. */
  failed: { change: Change; message: string }[];
}

export interface Client<Data extends object, Change, Result = unknown> {
  readonly providers: Provider[];
  readonly provider: ProviderId | null;
  readonly name: string | null;
  /** Whether a save, a check or a disconnection is on its way. */
  readonly busy: boolean;
  /** Opens the sign-in window. Call it from a click. */
  connect(provider: ProviderId): Promise<void>;
  /** Waits for the saves on their way, then forgets the connection and withdraws the access where it can. */
  disconnect(): Promise<void>;
  /** Another tab connected or disconnected. Returns a function that stops listening. */
  onConnectionChange(listener: (provider: ProviderId | null) => void): () => void;
  load(): Promise<{ data: Data & { writes?: string[] } }>;
  /** `change` must survive JSON. Saves run one after another. */
  save(change: Change): Promise<{ data: Data & { writes?: string[] }; result: Result }>;
  /** Checks later that each save is still in the file. Calls back only if one was saved again or could not be. */
  watch(callback: (found: Checked<Data, Change>) => void): () => void;
  /** For a page about to close: waits about two seconds, then checks its saves. */
  confirm(): Promise<Checked<Data, Change>>;
  account(): Promise<{ name: string; email: string }>;
  folderUrl(): Promise<string>;
}

export interface ClientDependencies {
  fetchFn?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  clock?: () => number;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  session?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

/** The second argument replaces the browser's own functions, for tests. */
export function createClient<Data extends object, Change, Result = unknown>(
  options: ClientOptions<Data, Change, Result>, dependencies?: ClientDependencies,
): Client<Data, Change, Result>;

export const PROVIDER_IDS: ProviderId[];
/** What each provider needs in connect-src of the page's Content-Security-Policy, beside 'self'. */
export const CONNECT_SOURCES: Record<ProviderId, string[]>;
export const CHECK_AFTER: number;
export const MAX_ATTEMPTS: number;
export const WRITE_LOG: number;
