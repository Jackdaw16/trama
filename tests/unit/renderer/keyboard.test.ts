import { afterEach, expect, it, vi } from 'vitest'
import { openFocusedMenu, shortcut } from '@/lib/utils'
import { SHORTCUTS } from '@/features/workspace/Dialogs'

afterEach(() => { document.body.replaceChildren() })

it('los atajos se escriben como en cada sistema', () => {
  for (const platform of ['win32', 'linux', undefined]) expect(SHORTCUTS.map(([keys]) => shortcut(keys, platform))).toEqual(SHORTCUTS.map(([keys]) => keys))
  expect(SHORTCUTS.map(([keys]) => shortcut(keys, 'darwin'))).toEqual(['⌘K', '⌘O', '⌘R', '⌘1, 2, 3, 4', 'Ctrl Tab', '⌘W', '⌘ Intro', '← →', 'Mayús F10', '⌘Z', '↑ ↓', 'Espacio', 'Mayús + clic', 'Esc'])
  expect(shortcut('Ctrl+Z', 'darwin')).toBe('⌘Z')
})

it('en un Mac, Mayús+F10 abre el menú de lo que tiene el foco, y solo si nadie lo ha abierto ya', () => {
  const button = document.body.appendChild(document.createElement('button')); const opened = vi.fn(); document.body.addEventListener('contextmenu', opened)
  let platform = 'darwin'; const listen = (event: KeyboardEvent): void => { openFocusedMenu(event, platform) }
  window.addEventListener('keydown', listen)
  const press = (init: KeyboardEventInit): void => { button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) }
  press({ key: 'F10' }); press({ key: 'F1', shiftKey: true }); expect(opened).toHaveBeenCalledTimes(0)
  press({ key: 'F10', shiftKey: true }); expect(opened).toHaveBeenCalledTimes(1); expect(opened.mock.calls[0]![0]).toMatchObject({ target: button })
  button.addEventListener('keydown', (event) => event.preventDefault(), { once: true }); press({ key: 'F10', shiftKey: true }); expect(opened).toHaveBeenCalledTimes(1)
  // En Windows y Linux ya lo hace el sistema: repetirlo abriría dos.
  platform = 'win32'; press({ key: 'F10', shiftKey: true }); expect(opened).toHaveBeenCalledTimes(1)
  window.removeEventListener('keydown', listen); document.body.removeEventListener('contextmenu', opened)
})
