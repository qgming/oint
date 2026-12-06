export interface UpdateState {
  status:
    | "idle"
    | "checking"
    | "available"
    | "downloading"
    | "downloaded"
    | "installing"
    | "up-to-date"
    | "error"
    | "disabled";
  currentVersion: string;
  version?: string;
  releaseNotes?: string;
  releaseDate?: string;
  checkedAt?: number;
  progress?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  error?: string;
  /** Unsigned macOS distributions open the downloaded archive for installation. */
  installation: "restart" | "manual";
}

export interface UpdateApi {
  updateState(): Promise<UpdateState>;
  subscribeUpdates(callback: (state: UpdateState) => void): () => void;
  checkForUpdates(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  installUpdate(): Promise<void>;
}

export const UPDATE_IPC = { state: "oint:updates:state" } as const;
