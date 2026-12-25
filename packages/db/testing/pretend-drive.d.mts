/** Types of pretend-drive.mjs (the pretend Google Drive; test code only). */
export type PretendFile = {
  owner: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  /** base64 */
  bytes: string;
  appProperties: Record<string, string>;
  /** Still in the Drive, and the app gets 404 for it. */
  forgotten?: boolean;
};

export type PretendFaults = {
  slowMs: number;
  silent: boolean;
  loseUploadAnswer: number;
  silentRemoval: boolean;
  loseRemovalAnswer: boolean;
  acceptDeletedIds: boolean;
  forgetOnReconnect: boolean;
  noChecksum: number;
  noParents: number;
  noType: number;
  noTrashed: number;
  binLag: boolean;
  silentFolders: boolean;
  noTrashedFolders: boolean;
  refuseRemoval: boolean;
  answerAs: { sub: string; email: string } | null;
  rotateRefresh: number;
};

export type PretendState = {
  accounts: Record<string, { email: string; revoked: boolean; blocked: boolean; full: boolean }>;
  refreshTokens: Record<string, string>;
  accessTokens: Record<string, string>;
  files: Record<string, PretendFile>;
  reserved: Record<string, string>;
  faults: PretendFaults;
  calls: { method: string; path: string }[];
  counter: number;
};

export type PretendStore = { load(): PretendState; save(state: PretendState): void };

export type PretendDrive = {
  fetch: typeof fetch;
  readonly state: PretendState;
  change<T>(fn: (state: PretendState) => T): T;
  calls(): { method: string; path: string }[];
  clearCalls(): void;
  setFault<K extends keyof PretendFaults>(name: K, value: PretendFaults[K]): void;
  revoke(sub: string): void;
  forget(sub: string): void;
  block(sub: string, on?: boolean): void;
  fill(sub: string, on?: boolean): void;
  loseFile(id: string): void;
  bin(id: string, on?: boolean): void;
  fileIds(sub?: string): string[];
  file(id: string): PretendFile | null;
};

export const CODE_PREFIX: string;
export function emptyState(): PretendState;
export function pretendCode(claims: {
  sub: string;
  email: string;
  challenge: string;
  scope?: string;
}): string;
export function createPretendDrive(store?: PretendStore): PretendDrive;
export function fileStore(path: string): PretendStore;
