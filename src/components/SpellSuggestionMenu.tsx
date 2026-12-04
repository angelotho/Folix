import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  BookPlus,
  ClipboardPaste,
  Copy,
  EyeOff,
  Scissors,
  SpellCheck,
  TextSelect,
} from 'lucide-react';
import { cn } from '../utils/format';

export interface SpellMenuSuggestionState {
  kind: 'spelling';
  word: string;
  suggestions: string[];
}

export interface SpellMenuEditState {
  kind: 'edit';
  hasSelection: boolean;
}

export type SpellMenuContent = SpellMenuSuggestionState | SpellMenuEditState;

export interface SpellMenuAnchor {
  x: number;
  y: number;
}

interface MenuAction {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  emphasis?: boolean;
  disabled?: boolean;
  run: () => void;
  separatorBefore?: boolean;
}

interface SpellSuggestionMenuProps {
  anchor: SpellMenuAnchor;
  content: SpellMenuContent;
  onApplySuggestion: (suggestion: string) => void;
  onIgnore: () => void;
  onAddToDictionary: () => void;
  onEditCommand: (command: 'cut' | 'copy' | 'paste' | 'selectAll') => void;
  onClose: (restoreFocus: boolean) => void;
}

const VIEWPORT_MARGIN = 8;

export function SpellSuggestionMenu({
  anchor,
  content,
  onApplySuggestion,
  onIgnore,
  onAddToDictionary,
  onEditCommand,
  onClose,
}: SpellSuggestionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y });

  const actions: MenuAction[] =
    content.kind === 'spelling'
      ? [
          ...content.suggestions.map<MenuAction>((suggestion, index) => ({
            id: `s-${index}`,
            label: suggestion,
            emphasis: index === 0,
            run: () => onApplySuggestion(suggestion),
          })),
          {
            id: 'ignore',
            label: 'Ignorar',
            icon: <EyeOff size={13.5} />,
            run: onIgnore,
            separatorBefore: true,
          },
          {
            id: 'add',
            label: 'Adicionar ao dicionário',
            icon: <BookPlus size={13.5} />,
            run: onAddToDictionary,
          },
        ]
      : [
          {
            id: 'cut',
            label: 'Recortar',
            icon: <Scissors size={13.5} />,
            shortcut: 'Ctrl+X',
            disabled: !content.hasSelection,
            run: () => onEditCommand('cut'),
          },
          {
            id: 'copy',
            label: 'Copiar',
            icon: <Copy size={13.5} />,
            shortcut: 'Ctrl+C',
            disabled: !content.hasSelection,
            run: () => onEditCommand('copy'),
          },
          {
            id: 'paste',
            label: 'Colar',
            icon: <ClipboardPaste size={13.5} />,
            shortcut: 'Ctrl+V',
            run: () => onEditCommand('paste'),
          },
          {
            id: 'select-all',
            label: 'Selecionar tudo',
            icon: <TextSelect size={13.5} />,
            shortcut: 'Ctrl+A',
            run: () => onEditCommand('selectAll'),
            separatorBefore: true,
          },
        ];

  const enabledIndexes = actions
    .map((action, index) => (action.disabled ? -1 : index))
    .filter((index) => index >= 0);

  // Mantém o menu inteiro dentro da janela
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    const maxLeft = window.innerWidth - rect.width - VIEWPORT_MARGIN;
    const maxTop = window.innerHeight - rect.height - VIEWPORT_MARGIN;
    let top = anchor.y;
    if (top > maxTop) {
      // Sem espaço abaixo: abre para cima do ponto de clique
      top = Math.max(VIEWPORT_MARGIN, anchor.y - rect.height - 4);
    }
    setPosition({
      left: Math.max(VIEWPORT_MARGIN, Math.min(anchor.x, maxLeft)),
      top: Math.max(VIEWPORT_MARGIN, top),
    });
  }, [anchor.x, anchor.y]);

  useEffect(() => {
    const first = enabledIndexes[0];
    if (first !== undefined) {
      itemRefs.current[first]?.focus({ preventScroll: true });
    } else {
      menuRef.current?.focus({ preventScroll: true });
    }
    // Foco inicial só na abertura
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fecha ao clicar fora, redimensionar ou perder o foco da janela
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose(false);
      }
    };
    const handleDismiss = () => onClose(false);
    document.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('blur', handleDismiss);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('blur', handleDismiss);
    };
  }, [onClose]);

  const moveFocus = useCallback(
    (direction: 1 | -1) => {
      if (enabledIndexes.length === 0) return;
      const active = document.activeElement;
      const current = itemRefs.current.findIndex((el) => el === active);
      const pos = enabledIndexes.indexOf(current);
      const nextPos =
        pos === -1
          ? direction === 1
            ? 0
            : enabledIndexes.length - 1
          : (pos + direction + enabledIndexes.length) % enabledIndexes.length;
      itemRefs.current[enabledIndexes[nextPos]]?.focus({ preventScroll: true });
    },
    [enabledIndexes]
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveFocus(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveFocus(-1);
        break;
      case 'Home':
        event.preventDefault();
        if (enabledIndexes.length) {
          itemRefs.current[enabledIndexes[0]]?.focus({ preventScroll: true });
        }
        break;
      case 'End':
        event.preventDefault();
        if (enabledIndexes.length) {
          itemRefs.current[enabledIndexes[enabledIndexes.length - 1]]?.focus({
            preventScroll: true,
          });
        }
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
        break;
      case 'Tab':
        event.preventDefault();
        moveFocus(event.shiftKey ? -1 : 1);
        break;
      default:
        break;
    }
  };

  const hasNoSuggestions =
    content.kind === 'spelling' && content.suggestions.length === 0;

  return (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      aria-label={
        content.kind === 'spelling'
          ? `Sugestões de ortografia para “${content.word}”`
          : 'Ações de edição'
      }
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      style={{ left: position.left, top: position.top }}
      className="no-print fixed z-50 min-w-[208px] max-w-[300px] origin-top-left rounded-xl border border-folix-border bg-folix-surface p-1 text-[13px] text-folix-text shadow-folix-lg outline-none animate-scale-in motion-reduce:animate-none"
    >
      {content.kind === 'spelling' && (
        <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-folix-text-muted">
          <SpellCheck size={12} aria-hidden="true" />
          <span className="truncate">
            Ortografia · <span className="text-folix-text-secondary">{content.word}</span>
          </span>
        </div>
      )}

      {hasNoSuggestions && (
        <div className="px-2.5 py-1.5 text-[12.5px] italic text-folix-text-muted">
          Nenhuma sugestão
        </div>
      )}

      {actions.map((action, index) => (
        <div key={action.id}>
          {action.separatorBefore && (index > 0 || hasNoSuggestions) && (
            <div className="my-1 h-px bg-folix-border-subtle" role="separator" />
          )}
          <button
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            type="button"
            role="menuitem"
            disabled={action.disabled}
            aria-disabled={action.disabled || undefined}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={(event) => {
              if (!action.disabled) event.currentTarget.focus({ preventScroll: true });
            }}
            onClick={() => {
              if (!action.disabled) action.run();
            }}
            className={cn(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none transition-colors duration-100',
              'focus-visible:bg-[var(--folix-surface-hover)] focus:bg-[var(--folix-surface-hover)]',
              'disabled:cursor-default disabled:opacity-40',
              action.emphasis && 'font-semibold'
            )}
          >
            {action.icon ? (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center text-folix-text-secondary">
                {action.icon}
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate">{action.label}</span>
            {action.shortcut ? (
              <span className="ml-4 shrink-0 text-[11px] tabular-nums text-folix-text-muted">
                {action.shortcut}
              </span>
            ) : null}
          </button>
        </div>
      ))}
    </div>
  );
}
