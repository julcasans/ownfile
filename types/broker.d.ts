export type ProviderId = 'google' | 'onedrive' | 'dropbox';
export type BrokerMessageCode =
  | 'connected' | 'try_again' | 'back' | 'expired' | 'denied' | 'incomplete' | 'unreachable' | 'not_configured';

export interface BrokerOptions {
  /** The same as in createClient. */
  appId: string;
  /** Shown in the sign-in window. */
  appName: string;
  /** The start of the cookies' names. `appId` by default. Never change it once the app has users. */
  cookiePrefix?: string;
  /** The same as in createClient. "/auth" by default. */
  authPath?: string;
  providers?: ProviderId[];
  /** Texts of the sign-in window by language, to change them or to add a language. */
  messages?: Record<string, Partial<Record<BrokerMessageCode, string>>>;
}

/** A provider is offered when its two values are set. */
export interface BrokerEnv {
  /** 32 random bytes, base64. Changing it disconnects every user. */
  COOKIE_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  DROPBOX_APP_KEY?: string;
  DROPBOX_APP_SECRET?: string;
}

export function createBroker(options: BrokerOptions): {
  handle(request: Request, env: BrokerEnv, fetchFn?: typeof fetch): Promise<Response>;
};
