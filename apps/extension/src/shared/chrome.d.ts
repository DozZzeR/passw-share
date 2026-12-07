export interface ChromeStorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface ChromeMessageSender {
  id?: string;
  url?: string;
  tab?: { id?: number; url?: string };
}

export interface ChromeAlarm {
  name: string;
}

export interface ChromeApi {
  runtime: {
    id: string;
    sendMessage<TRes = unknown>(message: unknown): Promise<TRes>;
    onMessage: {
      addListener(
        listener: (
          message: unknown,
          sender: ChromeMessageSender,
          sendResponse: (response: unknown) => void,
        ) => boolean | void,
      ): void;
    };
    getURL(path: string): string;
  };
  storage: {
    session: ChromeStorageArea;
    local: ChromeStorageArea;
  };
  tabs?: {
    query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<{ id?: number; url?: string }[]>;
    onRemoved?: {
      addListener(listener: (tabId: number) => void): void;
    };
  };
  action?: {
    setBadgeText(details: { text: string; tabId?: number }): Promise<void> | void;
    setBadgeBackgroundColor?(details: { color: string; tabId?: number }): Promise<void> | void;
  };
  permissions?: {
    request(permissions: { origins: string[] }): Promise<boolean>;
  };
  alarms?: {
    create(name: string, alarmInfo: { delayInMinutes?: number; when?: number }): Promise<void> | void;
    clear(name: string): Promise<boolean> | void;
    get?(name: string): Promise<ChromeAlarm | undefined>;
    onAlarm: {
      addListener(listener: (alarm: ChromeAlarm) => void): void;
    };
  };
  offscreen?: {
    hasDocument?(): Promise<boolean>;
    createDocument(params: { url: string; reasons: string[]; justification: string }): Promise<void>;
    closeDocument(): Promise<void>;
  };
}

declare global {
  const chrome: ChromeApi | undefined;
}
