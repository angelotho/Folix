/// <reference types="vite/client" />
import type {
  FileEncoding,
  FileReadResponse,
  FileSaveRequest,
  FileSaveResponse,
  LineEnding,
  RelativeFileReadResponse,
  SpellcheckContextMenuPayload,
  UpdateStatus,
} from './types/folix';

export interface FolixAPI {
  minimizeWindow: () => Promise<void>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<void>;
  confirmCloseWindow: () => Promise<void>;
  isWindowMaximized: () => Promise<boolean>;
  onMaximizedChange: (callback: (isMaximized: boolean) => void) => () => void;
  onRequestCloseWindow: (callback: () => void) => () => void;
  openFilesDialog: () => Promise<FileReadResponse[]>;
  readFile: (filePath: string) => Promise<FileReadResponse>;
  saveFile: (req: FileSaveRequest) => Promise<FileSaveResponse>;
  saveFileAs: (req: {
    defaultPath?: string;
    content: string;
    encoding?: FileEncoding;
    lineEnding?: LineEnding;
    isNewDocument?: boolean;
  }) => Promise<FileSaveResponse>;
  openRelativeFile: (
    baseDir: string,
    relPath: string
  ) => Promise<RelativeFileReadResponse>;
  getInitialFiles: () => Promise<FileReadResponse[]>;
  onOpenFileResult: (callback: (result: FileReadResponse) => void) => () => void;
  getPathForDroppedFile: (file: File) => string;
  exportPdf: (options: {
    defaultFileName: string;
    documentTitle: string;
    html: string;
  }) => Promise<{ ok: boolean; filePath?: string; cancelled?: boolean; error?: string }>;
  printDocument: (options: { html: string }) => Promise<{ ok: boolean; error?: string }>;
  openExternal: (url: string) => Promise<{ ok: boolean; error?: string }>;
  showInFolder: (filePath: string) => Promise<boolean>;
  getSystemTheme: () => Promise<'light' | 'dark'>;
  setThemePreference: (theme: 'light' | 'dark' | 'system') => Promise<void>;
  onSystemThemeChange: (callback: (theme: 'light' | 'dark') => void) => () => void;
  spellcheck: {
    onContextMenu: (
      callback: (payload: SpellcheckContextMenuPayload) => void
    ) => () => void;
    openAt: (x: number, y: number) => Promise<boolean>;
    setEnabled: (enabled: boolean) => Promise<void>;
    addWord: (word: string) => Promise<boolean>;
    removeWord: (word: string) => Promise<boolean>;
    listWords: () => Promise<string[]>;
  };
  checkForUpdate: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  openUpdateDownloadPage: () => Promise<void>;
  onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void;
}

declare global {
  interface Window {
    folixAPI: FolixAPI;
  }
}

