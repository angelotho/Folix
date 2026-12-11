import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  protocol,
  shell,
  nativeTheme,
  session,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setupAutoUpdater } from './updater';

const ALLOWED_MARKDOWN_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.mdown',
  '.mkd',
  '.txt',
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.ico',
  '.avif',
]);

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

// Must be called before app.whenReady()
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'folix-asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

// Corretor ortográfico: usa sempre o Hunspell do Chromium com o dicionário pt-BR
// embarcado, em vez do corretor nativo do Windows. Assim o resultado é o mesmo
// em qualquer máquina, com ou sem pacote de idioma pt-BR instalado no sistema.
// Precisa ser definido antes de app.whenReady().
app.commandLine.appendSwitch('disable-features', 'WinUseBrowserSpellChecker');

let mainWindow: BrowserWindow | null = null;
let isForceClosingWindow = false;
const openedDocumentDirs = new Set<string>();
const pendingInitialFiles: string[] = [];

type FileEncoding = 'utf8' | 'utf8-bom' | 'utf16le';
type LineEnding = '\r\n' | '\n';

interface FileDataPayload {
  filePath: string;
  fileName: string;
  directory: string;
  content: string;
  encoding?: FileEncoding;
  lineEnding?: LineEnding;
  size: number;
  updatedAt: string;
}

type FileReadResponse =
  | { ok: true; data: FileDataPayload }
  | { ok: false; error: string };

interface FileSaveRequest {
  filePath: string;
  content: string;
  encoding?: FileEncoding;
  lineEnding?: LineEnding;
  expectedUpdatedAt?: string;
  forceOverwrite?: boolean;
}

type FileSaveResponse =
  | { ok: true; data: FileDataPayload }
  | {
      ok: false;
      error: string;
      conflict?: boolean;
      diskUpdatedAt?: string;
      cancelled?: boolean;
    };

function isSupportedMarkdownPath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ALLOWED_MARKDOWN_EXTENSIONS.has(ext);
}

function extractFileArgs(argv: string[]): string[] {
  const startIndex = app.isPackaged ? 1 : 2;
  const results: string[] = [];

  for (let i = startIndex; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    const resolved = path.resolve(arg);
    if (isSupportedMarkdownPath(resolved) && fs.existsSync(resolved)) {
      results.push(resolved);
    }
  }
  return results;
}

function translateFsError(err: unknown, filePath: string): string {
  const code = (err as NodeJS.ErrnoException)?.code;
  const fileName = path.basename(filePath);

  switch (code) {
    case 'ENOENT':
      return `O arquivo "${fileName}" não foi encontrado. Ele pode ter sido movido, renomeado ou excluído.`;
    case 'EACCES':
    case 'EPERM':
      return `Permissão negada ao tentar ler "${fileName}". Verifique as permissões do arquivo no Windows.`;
    case 'EISDIR':
      return `O caminho "${fileName}" refere-se a uma pasta, não a um arquivo Markdown.`;
    case 'EBUSY':
      return `O arquivo "${fileName}" está bloqueado por outro programa no momento.`;
    default:
      return `Não foi possível abrir o arquivo "${fileName}". Verifique se ele é um documento Markdown válido.`;
  }
}

async function readMarkdownFile(rawPath: string): Promise<FileReadResponse> {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    return { ok: false, error: 'O caminho do arquivo informado é inválido.' };
  }

  const normalizedPath = path.resolve(rawPath.trim());

  if (!isSupportedMarkdownPath(normalizedPath)) {
    return {
      ok: false,
      error:
        'Formato não suportado. O Folix abre arquivos Markdown (.md, .markdown, .mdown, .mkd) e texto simples (.txt).',
    };
  }

  try {
    const stat = await fs.promises.stat(normalizedPath);
    if (!stat.isFile()) {
      return {
        ok: false,
        error: 'O item selecionado não é um arquivo válido.',
      };
    }

    if (stat.size > MAX_FILE_SIZE_BYTES) {
      return {
        ok: false,
        error:
          'Este arquivo excede o limite de 25 MB suportado para leitura segura e fluida.',
      };
    }

    const buffer = await fs.promises.readFile(normalizedPath);

    // Detect binary payload (null bytes outside UTF-16 BOM)
    const sampleLength = Math.min(buffer.length, 4096);
    const hasUtf16Bom =
      buffer.length >= 2 &&
      ((buffer[0] === 0xff && buffer[1] === 0xfe) ||
        (buffer[0] === 0xfe && buffer[1] === 0xff));

    if (!hasUtf16Bom) {
      for (let i = 0; i < sampleLength; i++) {
        if (buffer[i] === 0) {
          return {
            ok: false,
            error: `O arquivo "${path.basename(
              normalizedPath
            )}" parece conter dados binários e não pode ser exibido como Markdown.`,
          };
        }
      }
    }

    let content: string;
    let encoding: FileEncoding = 'utf8';
    const hasUtf8Bom =
      buffer.length >= 3 &&
      buffer[0] === 0xef &&
      buffer[1] === 0xbb &&
      buffer[2] === 0xbf;

    if (hasUtf16Bom && buffer[0] === 0xff && buffer[1] === 0xfe) {
      encoding = 'utf16le';
      content = buffer.subarray(2).toString('utf16le');
    } else {
      content = buffer.toString('utf8');
      if (hasUtf8Bom || content.charCodeAt(0) === 0xfeff) {
        encoding = 'utf8-bom';
        if (content.charCodeAt(0) === 0xfeff) {
          content = content.slice(1);
        }
      }
    }

    const lineEnding: LineEnding = content.includes('\r\n') ? '\r\n' : '\n';
    const directory = path.dirname(normalizedPath);
    openedDocumentDirs.add(path.resolve(directory));

    return {
      ok: true,
      data: {
        filePath: normalizedPath,
        fileName: path.basename(normalizedPath),
        directory,
        content,
        encoding,
        lineEnding,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      },
    };
  } catch (err) {
    return { ok: false, error: translateFsError(err, normalizedPath) };
  }
}

function translateWriteError(err: unknown, filePath: string): string {
  const code = (err as NodeJS.ErrnoException)?.code;
  const fileName = path.basename(filePath);

  switch (code) {
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return `Não foi possível salvar "${fileName}". O arquivo ou a pasta é somente leitura ou não possui permissão de escrita.`;
    case 'EBUSY':
      return `O arquivo "${fileName}" está aberto ou bloqueado por outro programa no momento.`;
    case 'ENOSPC':
      return `Não há espaço suficiente em disco para salvar "${fileName}".`;
    case 'ENOENT':
      return `A pasta de destino de "${fileName}" não existe mais. Use "Salvar como" para escolher outro local.`;
    default:
      return `Não foi possível salvar "${fileName}". Verifique as permissões e tente novamente.`;
  }
}

async function writeMarkdownFileSafe(
  options: FileSaveRequest
): Promise<FileSaveResponse> {
  if (!options || typeof options.filePath !== 'string' || options.filePath.trim().length === 0) {
    return { ok: false, error: 'Caminho de destino inválido para salvamento.' };
  }

  const normalizedPath = path.resolve(options.filePath.trim());
  const resolvedDir = path.resolve(path.dirname(normalizedPath));

  if (!isSupportedMarkdownPath(normalizedPath)) {
    return {
      ok: false,
      error:
        'Extensão não suportada para salvamento. Utilize .md, .markdown, .mdown, .mkd ou .txt.',
    };
  }

  if (!openedDocumentDirs.has(resolvedDir)) {
    return {
      ok: false,
      error: 'Diretório não autorizado para gravação direta. Utilize "Salvar como".',
    };
  }

  const encoding: FileEncoding = options.encoding || 'utf8';
  const lineEnding: LineEnding = options.lineEnding || '\n';
  const rawContent = typeof options.content === 'string' ? options.content : '';

  try {
    let existingStat: fs.Stats | null = null;
    try {
      existingStat = await fs.promises.stat(normalizedPath);
    } catch (statErr) {
      if ((statErr as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw statErr;
      }
    }

    if (
      existingStat &&
      !options.forceOverwrite &&
      options.expectedUpdatedAt
    ) {
      const expectedTime = new Date(options.expectedUpdatedAt).getTime();
      const diskTime = existingStat.mtime.getTime();
      if (
        !Number.isNaN(expectedTime) &&
        Math.abs(diskTime - expectedTime) > 1500
      ) {
        return {
          ok: false,
          conflict: true,
          diskUpdatedAt: existingStat.mtime.toISOString(),
          error:
            'Este arquivo foi modificado por outro programa fora do Folix desde a última leitura ou salvamento.',
        };
      }
    }

    const normalizedText =
      lineEnding === '\r\n'
        ? rawContent.replace(/\r?\n/g, '\r\n')
        : rawContent.replace(/\r\n/g, '\n');

    let buffer: Buffer;
    if (encoding === 'utf16le') {
      buffer = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(normalizedText, 'utf16le'),
      ]);
    } else if (encoding === 'utf8-bom') {
      buffer = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(normalizedText, 'utf8'),
      ]);
    } else {
      buffer = Buffer.from(normalizedText, 'utf8');
    }

    const tempPath = `${normalizedPath}.folix-${process.pid}-${Date.now()}.tmp`;
    let wroteViaRename = false;

    try {
      await fs.promises.writeFile(tempPath, buffer);
      await fs.promises.rename(tempPath, normalizedPath);
      wroteViaRename = true;
    } catch (atomicErr) {
      // Remove temporary file if still present
      await fs.promises.unlink(tempPath).catch(() => undefined);

      // On Windows, OneDrive/ACL/in-use locks can reject rename; try direct write fallback
      if (!wroteViaRename) {
        const errCode = (atomicErr as NodeJS.ErrnoException)?.code;
        if (errCode === 'ENOENT' || errCode === 'ENOSPC') {
          throw atomicErr;
        }
        await fs.promises.writeFile(normalizedPath, buffer);
      }
    }

    const newStat = await fs.promises.stat(normalizedPath);

    return {
      ok: true,
      data: {
        filePath: normalizedPath,
        fileName: path.basename(normalizedPath),
        directory: path.dirname(normalizedPath),
        content: normalizedText,
        encoding,
        lineEnding,
        size: newStat.size,
        updatedAt: newStat.mtime.toISOString(),
      },
    };
  } catch (err) {
    return { ok: false, error: translateWriteError(err, normalizedPath) };
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type ThemePreference = 'light' | 'dark' | 'system';

function getThemePreferencePath(): string {
  return path.join(app.getPath('userData'), 'folix-theme.json');
}

function loadSavedThemePreference(): ThemePreference {
  try {
    const raw = fs.readFileSync(getThemePreferencePath(), 'utf8');
    const parsed = JSON.parse(raw) as { theme?: string };
    if (
      parsed.theme === 'light' ||
      parsed.theme === 'dark' ||
      parsed.theme === 'system'
    ) {
      return parsed.theme;
    }
  } catch {
    // Fallback to system when preference file does not exist yet
  }
  return 'system';
}

function saveThemePreference(theme: ThemePreference): void {
  void fs.promises
    .writeFile(getThemePreferencePath(), JSON.stringify({ theme }), 'utf8')
    .catch(() => {
      // Ignore persistence write error gracefully
    });
}

function resolveWindowBackgroundColor(theme: ThemePreference): string {
  const isDark =
    theme === 'dark' ||
    (theme === 'system' && nativeTheme.shouldUseDarkColors);
  return isDark ? '#0B0C10' : '#F4F2ED';
}

let bgColorUpdateTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleWindowBackgroundSync(theme: ThemePreference): void {
  if (bgColorUpdateTimer !== null) {
    clearTimeout(bgColorUpdateTimer);
  }
  bgColorUpdateTimer = setTimeout(() => {
    bgColorUpdateTimer = null;
    mainWindow?.setBackgroundColor(resolveWindowBackgroundColor(theme));
  }, 280);
}

// ---------------------------------------------------------------------------
// Corretor ortográfico (pt-BR, offline)
// ---------------------------------------------------------------------------

const SPELLCHECK_LANGUAGE = 'pt-BR';
// O Chromium procura `<userData>/Dictionaries/<idioma>-<versão>.bdic`. O Electron 33
// usa a versão padrão `-3-0` para pt-BR; gravamos também `-3-1` para que uma
// atualização futura do Electron continue encontrando o arquivo sem baixar nada.
const SPELLCHECK_DICTIONARY_NAMES = ['pt-BR-3-0.bdic', 'pt-BR-3-1.bdic'];
const SPELLCHECK_WORD_MAX_LENGTH = 64;

function resolveBundledDictionaryPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'dictionaries', 'pt-BR.bdic')
    : path.join(__dirname, '..', 'resources', 'dictionaries', 'pt-BR.bdic');
}

/**
 * Copia o dicionário embarcado para a pasta que o Chromium consulta antes de
 * tentar qualquer download. Com o arquivo no lugar, nenhuma requisição de rede
 * é feita para obter o dicionário.
 */
function installBundledSpellcheckDictionary(): void {
  try {
    const source = resolveBundledDictionaryPath();
    const sourceStat = fs.statSync(source);
    const targetDir = path.join(app.getPath('userData'), 'Dictionaries');
    fs.mkdirSync(targetDir, { recursive: true });
    for (const name of SPELLCHECK_DICTIONARY_NAMES) {
      const target = path.join(targetDir, name);
      let needsCopy = true;
      try {
        needsCopy = fs.statSync(target).size !== sourceStat.size;
      } catch {
        needsCopy = true;
      }
      if (needsCopy) {
        fs.copyFileSync(source, target);
      }
    }
  } catch (error) {
    console.warn('[spellcheck] Falha ao instalar o dicionário pt-BR embarcado:', error);
  }
}

function configureSpellchecker(): void {
  const ses = session.defaultSession;
  ses.setSpellCheckerLanguages([SPELLCHECK_LANGUAGE]);
  ses.setSpellCheckerEnabled(true);
  ses.on('spellcheck-dictionary-download-begin', (_event, language) => {
    console.warn(`[spellcheck] Download inesperado do dicionário "${language}".`);
  });
  ses.on('spellcheck-dictionary-download-failure', (_event, language) => {
    console.warn(`[spellcheck] Falha ao obter o dicionário "${language}".`);
  });
}

interface SpellcheckContextMenuPayload {
  x: number;
  y: number;
  misspelledWord: string;
  suggestions: string[];
  hasSelection: boolean;
}

function normalizeSpellcheckWord(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const word = raw.normalize('NFC');
  if (word.length < 1 || word.length > SPELLCHECK_WORD_MAX_LENGTH) return null;
  // Sem espaços nem caracteres de controle; precisa conter ao menos uma letra.
  if (/[\s\p{Cc}\p{Cf}]/u.test(word)) return null;
  if (!/\p{L}/u.test(word)) return null;
  return word;
}

// ---------------------------------------------------------------------------
// Exportação PDF
// ---------------------------------------------------------------------------

const MAX_PDF_HTML_LENGTH = 80 * 1024 * 1024; // 80 MB de HTML renderizado
const PDF_RENDER_TIMEOUT_MS = 60_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function pdfHeaderFooterStyle(): string {
  return [
    'width:100%',
    'box-sizing:border-box',
    'padding:0 20mm',
    "font-family:'Segoe UI',Arial,sans-serif",
    'font-size:8.5px',
    'color:#8a8a93',
    'display:flex',
    'justify-content:space-between',
    'align-items:center',
    '-webkit-print-color-adjust:exact',
  ].join(';');
}

/**
 * Monta o documento numa janela oculta com a página isolada pdf.html (papel
 * branco, sem tema nem layout do app). Usada pela exportação PDF e pela
 * impressão. A janela segue as mesmas restrições de segurança da principal e
 * não tem preload. Quem chama é responsável por destruí-la.
 */
async function loadPrintableDocument(html: string): Promise<BrowserWindow> {
  const printWindow = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    backgroundColor: '#ffffff',
    parent: mainWindow ?? undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  printWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  printWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  try {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) {
      await printWindow.loadURL(new URL('pdf.html', devServerUrl).toString());
    } else {
      await printWindow.loadFile(path.join(__dirname, '..', 'dist', 'pdf.html'));
    }

    await withTimeout(
      printWindow.webContents.executeJavaScript(
        `window.folixRenderPdf(${JSON.stringify(html)})`,
        true
      ),
      PDF_RENDER_TIMEOUT_MS,
      'Tempo esgotado ao montar o documento.'
    );
    return printWindow;
  } catch (error) {
    if (!printWindow.isDestroyed()) printWindow.destroy();
    throw error;
  }
}

function isValidPrintableHtml(html: unknown): html is string {
  return typeof html === 'string' && html.length > 0 && html.length <= MAX_PDF_HTML_LENGTH;
}

async function renderPdfDocument(html: string, documentTitle: string): Promise<Buffer> {
  const pdfWindow = await loadPrintableDocument(html);
  try {
    const safeTitle = escapeHtml(documentTitle);
    const style = pdfHeaderFooterStyle();

    return await pdfWindow.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      // Margens em polegadas: ~22 mm em cima/embaixo, ~20 mm nas laterais
      margins: { top: 0.87, bottom: 0.87, left: 0.79, right: 0.79 },
      displayHeaderFooter: true,
      headerTemplate: `<div style="${style}"><span style="max-width:75%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;">${safeTitle}</span><span></span></div>`,
      footerTemplate: `<div style="${style}"><span></span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      generateDocumentOutline: true,
      generateTaggedPDF: true,
    });
  } finally {
    if (!pdfWindow.isDestroyed()) pdfWindow.destroy();
  }
}

/**
 * Abre o diálogo de impressão do Windows para o documento montado na página
 * isolada. Papel e margens vêm da impressora/diálogo; as margens padrão
 * seguem o @page de src/pdf/pdf.css.
 */
async function printDocument(html: string): Promise<{ ok: boolean; error?: string }> {
  const printWindow = await loadPrintableDocument(html);
  return new Promise((resolve) => {
    printWindow.webContents.print(
      { silent: false, printBackground: true, margins: { marginType: 'default' } },
      (success, failureReason) => {
        if (!printWindow.isDestroyed()) printWindow.destroy();
        if (success) {
          resolve({ ok: true });
        } else if (failureReason === 'cancelled' || failureReason === 'Print job canceled') {
          resolve({ ok: false });
        } else {
          console.error('[print] Falha na impressão:', failureReason);
          resolve({
            ok: false,
            error: 'Não foi possível concluir a impressão no Windows.',
          });
        }
      }
    );
  });
}

function createMainWindow(): BrowserWindow {
  const iconPath = path.join(__dirname, '..', 'build', 'icon.ico');
  const initialTheme = loadSavedThemePreference();

  const win = new BrowserWindow({
    width: 1340,
    height: 860,
    minWidth: 820,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: resolveWindowBackgroundColor(initialTheme),
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
  });

  win.once('ready-to-show', () => {
    // Sempre abre maximizado (janela ocupando a tela toda, com barra de tarefas visível)
    win.maximize();
    win.show();
  });

  win.on('maximize', () => {
    win.webContents.send('window:maximized-changed', true);
  });

  win.on('unmaximize', () => {
    win.webContents.send('window:maximized-changed', false);
  });

  win.on('close', (event) => {
    if (isForceClosingWindow) return;
    event.preventDefault();
    win.webContents.send('window:request-close');
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Menu de contexto do editor: o Chromium informa a palavra errada e as
  // sugestões (funciona com o Hunspell e com o corretor nativo do Windows); o
  // renderer desenha o menu com o visual do Folix.
  win.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable) return;
    const payload: SpellcheckContextMenuPayload = {
      x: params.x,
      y: params.y,
      misspelledWord: params.misspelledWord ?? '',
      suggestions: (params.dictionarySuggestions ?? []).slice(0, 5),
      hasSelection: (params.selectionText ?? '').length > 0,
    };
    win.webContents.send('spellcheck:context-menu', payload);
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl && targetUrl.startsWith(devServerUrl)) {
      return;
    }
    const prodIndexUrl = pathToFileURL(
      path.join(__dirname, '..', 'dist', 'index.html')
    ).toString();
    if (targetUrl === prodIndexUrl) {
      return;
    }
    event.preventDefault();
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    win.loadURL(devServerUrl);
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  return win;
}

// Identidade na barra de tarefas: o instalador cria os atalhos com o appId
// `com.folix.app`. A versão portátil usa um ID próprio para que o Windows não a
// agrupe sob o ícone fixado da versão instalada (o que fazia parecer que o app
// "voltava" de versão ao reabrir pelo ícone fixado).
app.setAppUserModelId(
  process.env.PORTABLE_EXECUTABLE_FILE ? 'com.folix.app.portable' : 'com.folix.app',
);

// Enforce single instance on Windows 11
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  pendingInitialFiles.push(...extractFileArgs(process.argv));

  app.on('second-instance', async (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();

      const files = extractFileArgs(commandLine);
      for (const filePath of files) {
        const result = await readMarkdownFile(filePath);
        mainWindow.webContents.send('app:open-file-result', result);
      }
    }
  });

  app.whenReady().then(() => {
    // Secure local image protocol for relative Markdown images
    protocol.handle('folix-asset', async (request) => {
      try {
        const parsedUrl = new URL(request.url);
        const baseDir = parsedUrl.searchParams.get('baseDir');
        const relPathRaw = parsedUrl.searchParams.get('relPath');

        if (!baseDir || !relPathRaw) {
          return new Response('Parâmetros de imagem ausentes.', { status: 400 });
        }

        const resolvedBase = path.resolve(baseDir);
        if (!openedDocumentDirs.has(resolvedBase)) {
          return new Response('Acesso não autorizado ao diretório.', { status: 403 });
        }

        // Strip query/hash fragments from markdown image paths and decode URI sequences
        const cleanRel = decodeURIComponent(relPathRaw.split(/[?#]/)[0]);
        const targetPath = path.resolve(resolvedBase, cleanRel);

        // Allow assets in the document directory or up to 2 ancestor levels (e.g. ../assets/img.png)
        const allowedScopeRoot = path.resolve(resolvedBase, '..', '..');
        const relToScope = path.relative(allowedScopeRoot, targetPath);
        if (relToScope.startsWith('..') || path.isAbsolute(relToScope)) {
          return new Response('Caminho fora do escopo permitido do documento.', {
            status: 403,
          });
        }

        const ext = path.extname(targetPath).toLowerCase();
        if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
          return new Response('Tipo de arquivo de imagem não permitido.', {
            status: 403,
          });
        }

        const stat = await fs.promises.stat(targetPath);
        if (!stat.isFile()) {
          return new Response('Imagem não encontrada.', { status: 404 });
        }

        return net.fetch(pathToFileURL(targetPath).toString());
      } catch {
        return new Response('Imagem indisponível.', { status: 404 });
      }
    });

    installBundledSpellcheckDictionary();
    configureSpellchecker();

    mainWindow = createMainWindow();

    setupAutoUpdater({
      getWindow: () => mainWindow,
      allowForceClose: () => {
        isForceClosingWindow = true;
      },
    });

    // Window control IPC
    ipcMain.handle('window:minimize', () => {
      mainWindow?.minimize();
    });

    ipcMain.handle('window:toggle-maximize', () => {
      if (!mainWindow) return false;
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
        return false;
      }
      mainWindow.maximize();
      return true;
    });

    ipcMain.handle('window:close', () => {
      mainWindow?.close();
    });

    ipcMain.handle('window:confirm-close', () => {
      isForceClosingWindow = true;
      mainWindow?.close();
    });

    ipcMain.handle('window:is-maximized', () => {
      return mainWindow?.isMaximized() ?? false;
    });

    // Open file dialog
    ipcMain.handle('dialog:open-files', async () => {
      if (!mainWindow) return [];
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title: 'Abrir documento Markdown',
        properties: ['openFile', 'multiSelections'],
        filters: [
          {
            name: 'Documentos Markdown',
            extensions: ['md', 'markdown', 'mdown', 'mkd', 'txt'],
          },
          { name: 'Todos os arquivos', extensions: ['*'] },
        ],
      });

      if (canceled || filePaths.length === 0) return [];
      return Promise.all(filePaths.map((p) => readMarkdownFile(p)));
    });

    // Read single file
    ipcMain.handle('file:read', async (_event, filePath: string) => {
      return readMarkdownFile(filePath);
    });

    // Safe atomic save to original file
    ipcMain.handle('file:save', async (_event, req: FileSaveRequest) => {
      return writeMarkdownFileSafe(req);
    });

    // Save As dialog
    ipcMain.handle(
      'file:save-as',
      async (
        _event,
        req: {
          defaultPath?: string;
          content: string;
          encoding?: FileEncoding;
          lineEnding?: LineEnding;
          isNewDocument?: boolean;
        }
      ): Promise<FileSaveResponse> => {
        if (!mainWindow) {
          return { ok: false, error: 'Janela principal indisponível.' };
        }

        const isNewDocument = req?.isNewDocument === true;

        // New documents have no location yet: suggest the user's Documents folder
        // with a sanitized file name (directory components are discarded).
        let defaultPath = req.defaultPath;
        if (isNewDocument) {
          const suggestedName = path.basename(
            typeof req.defaultPath === 'string' && req.defaultPath.trim()
              ? req.defaultPath.trim()
              : 'Sem título.md'
          );
          defaultPath = path.join(app.getPath('documents'), suggestedName);
        }

        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          title: isNewDocument ? 'Salvar novo documento' : 'Salvar documento como',
          defaultPath,
          filters: isNewDocument
            ? [
                {
                  name: 'Documento Markdown (*.md)',
                  extensions: ['md', 'markdown', 'mdown', 'mkd'],
                },
              ]
            : [
                {
                  name: 'Documentos Markdown (*.md)',
                  extensions: ['md', 'markdown', 'mdown', 'mkd'],
                },
                { name: 'Texto simples (*.txt)', extensions: ['txt'] },
              ],
        });

        if (canceled || !filePath) {
          return { ok: false, error: '', cancelled: true };
        }

        let targetPath: string;
        if (isNewDocument) {
          targetPath = isSupportedMarkdownPath(filePath) &&
            path.extname(filePath).toLowerCase() !== '.txt'
            ? filePath
            : `${filePath}.md`;
        } else {
          targetPath = path.extname(filePath) ? filePath : `${filePath}.md`;
        }
        openedDocumentDirs.add(path.resolve(path.dirname(targetPath)));

        return writeMarkdownFileSafe({
          filePath: targetPath,
          content: req.content,
          encoding: req.encoding,
          lineEnding: req.lineEnding,
          forceOverwrite: true,
        });
      }
    );

    // Open a relative markdown link inside an opened document
    ipcMain.handle(
      'file:open-relative',
      async (_event, baseDir: string, relPath: string) => {
        if (!baseDir || !relPath) {
          return { ok: false, error: 'Caminho relativo inválido.' };
        }
        const resolvedBase = path.resolve(baseDir);
        if (!openedDocumentDirs.has(resolvedBase)) {
          return { ok: false, error: 'Diretório de origem não autorizado.' };
        }

        const hashIndex = relPath.indexOf('#');
        const filePart = hashIndex >= 0 ? relPath.slice(0, hashIndex) : relPath;
        const anchor = hashIndex >= 0 ? relPath.slice(hashIndex + 1) : undefined;

        const cleanPath = decodeURIComponent(filePart.split('?')[0]);
        const resolvedTarget = path.resolve(resolvedBase, cleanPath);

        const allowedRoot = path.resolve(resolvedBase, '..', '..');
        const relToScope = path.relative(allowedRoot, resolvedTarget);
        if (relToScope.startsWith('..') || path.isAbsolute(relToScope)) {
          return {
            ok: false,
            error:
              'Por segurança, não é permitido navegar para diretórios fora da estrutura do documento.',
          };
        }

        const res = await readMarkdownFile(resolvedTarget);
        return { ...res, anchor };
      }
    );

    // Get initial files passed via command line / Explorer double-click
    ipcMain.handle('app:get-initial-files', async () => {
      if (pendingInitialFiles.length === 0) return [];
      const pathsToOpen = pendingInitialFiles.splice(0, pendingInitialFiles.length);
      return Promise.all(pathsToOpen.map((p) => readMarkdownFile(p)));
    });

    // Exporta o documento para PDF vetorial. O HTML renderizado do documento é
    // montado numa janela oculta e isolada (pdf.html) com folha de estilo
    // própria de papel branco, sem herdar tema, Tailwind ou layout do app.
    ipcMain.handle(
      'file:export-pdf',
      async (
        _event,
        options: { defaultFileName: string; documentTitle: string; html: string }
      ) => {
        if (!mainWindow) {
          return { ok: false, error: 'Janela principal indisponível.' };
        }
        if (!options || !isValidPrintableHtml(options.html)) {
          return {
            ok: false,
            error: 'O conteúdo do documento é inválido ou grande demais para exportar.',
          };
        }

        const rawName =
          typeof options.defaultFileName === 'string' ? options.defaultFileName : '';
        const baseName =
          path
            .basename(rawName)
            .replace(/\.(md|markdown|mdown|mkd|txt)$/i, '')
            .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
            .trim() || 'documento';
        const rawTitle =
          typeof options.documentTitle === 'string' ? options.documentTitle : '';
        const documentTitle = rawTitle.trim().slice(0, 200) || baseName;

        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          title: 'Exportar documento para PDF',
          defaultPath: `${baseName}.pdf`,
          filters: [{ name: 'Documento PDF (*.pdf)', extensions: ['pdf'] }],
        });

        if (canceled || !filePath) {
          return { ok: false, cancelled: true };
        }

        let pdfData: Buffer;
        try {
          pdfData = await renderPdfDocument(options.html, documentTitle);
        } catch (error) {
          console.error('[pdf] Falha ao gerar o PDF:', error);
          return {
            ok: false,
            error: 'Não foi possível montar o PDF deste documento. Tente novamente.',
          };
        }

        try {
          await fs.promises.writeFile(filePath, pdfData);
          return { ok: true, filePath };
        } catch {
          return {
            ok: false,
            error:
              'Não foi possível gravar o arquivo PDF. Verifique se o destino possui permissão de escrita e não está aberto em outro aplicativo.',
          };
        }
      }
    );

    // Diálogo de impressão do Windows, com o mesmo visual da exportação PDF
    ipcMain.handle('file:print', async (_event, options: { html: string }) => {
      if (!mainWindow) return { ok: false, error: 'Janela indisponível.' };
      if (!options || !isValidPrintableHtml(options.html)) {
        return {
          ok: false,
          error: 'O conteúdo do documento é inválido ou grande demais para imprimir.',
        };
      }
      try {
        return await printDocument(options.html);
      } catch (error) {
        console.error('[print] Falha ao montar o documento:', error);
        return {
          ok: false,
          error: 'Não foi possível preparar o documento para impressão. Tente novamente.',
        };
      }
    });

    // Open external URL safely in Windows default browser
    ipcMain.handle('shell:open-external', async (_event, rawUrl: string) => {
      try {
        const parsed = new URL(rawUrl);
        if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
          return {
            ok: false,
            error: 'Por segurança, apenas links HTTP, HTTPS ou e-mail podem ser abertos.',
          };
        }
        await shell.openExternal(parsed.toString());
        return { ok: true };
      } catch {
        return { ok: false, error: 'Endereço externo inválido.' };
      }
    });

    // Show file in Windows Explorer
    ipcMain.handle('shell:show-in-folder', (_event, filePath: string) => {
      if (typeof filePath === 'string' && fs.existsSync(filePath)) {
        shell.showItemInFolder(path.resolve(filePath));
        return true;
      }
      return false;
    });

    // Corretor ortográfico
    ipcMain.handle('spellcheck:set-enabled', (_event, enabled: unknown) => {
      if (typeof enabled !== 'boolean') return;
      session.defaultSession.setSpellCheckerEnabled(enabled);
    });

    // Ctrl+. no editor: simula um clique direito no ponto do cursor para que o
    // Chromium identifique a palavra errada e dispare o 'context-menu' acima.
    ipcMain.handle('spellcheck:open-at', (event, rawX: unknown, rawY: unknown) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || win !== mainWindow) return false;
      if (typeof rawX !== 'number' || typeof rawY !== 'number') return false;
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return false;
      const [width, height] = win.getContentSize();
      const x = Math.round(rawX);
      const y = Math.round(rawY);
      if (x < 0 || y < 0 || x > width || y > height) return false;
      const base = { x, y, button: 'right' as const, clickCount: 1 };
      win.webContents.sendInputEvent({ type: 'mouseDown', ...base });
      win.webContents.sendInputEvent({ type: 'mouseUp', ...base });
      return true;
    });

    ipcMain.handle('spellcheck:add-word', (_event, rawWord: unknown) => {
      const word = normalizeSpellcheckWord(rawWord);
      if (!word) return false;
      return session.defaultSession.addWordToSpellCheckerDictionary(word);
    });

    ipcMain.handle('spellcheck:remove-word', (_event, rawWord: unknown) => {
      const word = normalizeSpellcheckWord(rawWord);
      if (!word) return false;
      return session.defaultSession.removeWordFromSpellCheckerDictionary(word);
    });

    ipcMain.handle('spellcheck:list-words', async () => {
      try {
        const words = await session.defaultSession.listWordsInSpellCheckerDictionary();
        return [...words].sort((a, b) =>
          a.localeCompare(b, 'pt-BR', { sensitivity: 'base' })
        );
      } catch {
        return [];
      }
    });

    // System theme & preference sync
    ipcMain.handle('theme:get-system', () => {
      return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    });

    ipcMain.handle(
      'theme:set-preference',
      (_event, theme: ThemePreference) => {
        if (theme !== 'light' && theme !== 'dark' && theme !== 'system') return;
        saveThemePreference(theme);
        scheduleWindowBackgroundSync(theme);
      }
    );

    nativeTheme.on('updated', () => {
      const currentPreference = loadSavedThemePreference();
      if (currentPreference === 'system') {
        scheduleWindowBackgroundSync('system');
      }
      mainWindow?.webContents.send(
        'theme:system-changed',
        nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
      );
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
