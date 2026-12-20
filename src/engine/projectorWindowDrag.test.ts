import { describe, expect, it } from 'vitest';
import {
  isProjectorWindowDragTarget,
  PROJECTOR_DRAG_REGION_STYLE,
  PROJECTOR_NO_DRAG_REGION_STYLE,
  PROJECTOR_WINDOW_DRAG_HINT,
  readProjectorWindowModeFromSearch,
  resolveProjectorStageChrome,
} from './projectorWindowDrag';

describe('resolveProjectorStageChrome', () => {
  it('borderless: drag-область видима всегда, даже при скрытом меню', () => {
    /* Регрессия BUG-19: раньше drag-область пряталась вместе с меню. */
    const chrome = resolveProjectorStageChrome({
      mode: 'borderless',
      menuVisible: false,
      uiPulse: false,
    });
    expect(chrome.dragRegion).toBe(true);
    expect(chrome.hint).toBe(PROJECTOR_WINDOW_DRAG_HINT);
    expect(chrome.menuButton).toBe(false);
  });

  it('borderless: drag-область не зависит от импульса меню', () => {
    const withPulse = resolveProjectorStageChrome({
      mode: 'borderless',
      menuVisible: false,
      uiPulse: true,
    });
    const withoutPulse = resolveProjectorStageChrome({
      mode: 'borderless',
      menuVisible: true,
      uiPulse: false,
    });
    expect(withPulse.dragRegion).toBe(true);
    expect(withoutPulse.dragRegion).toBe(true);
    expect(withPulse.hint).toBe(withoutPulse.hint);
  });

  it('windowed: системное перемещение за заголовок, drag UI не показывается', () => {
    const chrome = resolveProjectorStageChrome({
      mode: 'windowed',
      menuVisible: true,
      uiPulse: false,
    });
    expect(chrome.dragRegion).toBe(false);
    expect(chrome.hint).toBeNull();
    expect(chrome.menuButton).toBe(true);
    /* В оконном режиме системная рамка уже есть — «В окно» было бы ложной кнопкой. */
    expect(chrome.windowedButton).toBe(false);
  });

  it('fullscreen: нет ложной подсказки о перетаскивании', () => {
    const chrome = resolveProjectorStageChrome({
      mode: 'fullscreen',
      menuVisible: true,
      uiPulse: true,
    });
    expect(chrome.dragRegion).toBe(false);
    expect(chrome.hint).toBeNull();
    /* Возврат в оконный режим в fullscreen — реальное действие. */
    expect(chrome.windowedButton).toBe(true);
  });

  it('неизвестный режим: без drag UI (браузер, режим не получен)', () => {
    const chrome = resolveProjectorStageChrome({
      mode: null,
      menuVisible: true,
      uiPulse: false,
    });
    expect(chrome.dragRegion).toBe(false);
    expect(chrome.hint).toBeNull();
    expect(chrome.windowedButton).toBe(false);
  });

  it('borderless: кнопка «В окно» доступна (переход в оконный режим)', () => {
    const chrome = resolveProjectorStageChrome({
      mode: 'borderless',
      menuVisible: true,
      uiPulse: false,
    });
    expect(chrome.windowedButton).toBe(true);
  });

  it('кнопки управляются только постоянной настройкой menuVisible (BUG-22)', () => {
    expect(
      resolveProjectorStageChrome({ mode: 'borderless', menuVisible: true, uiPulse: false })
        .menuButton,
    ).toBe(true);
    expect(
      resolveProjectorStageChrome({ mode: 'borderless', menuVisible: true, uiPulse: true })
        .menuButton,
    ).toBe(true);
    /* Ручное скрытие: transient-импульс не показывает кнопки. */
    expect(
      resolveProjectorStageChrome({ mode: 'borderless', menuVisible: false, uiPulse: false })
        .menuButton,
    ).toBe(false);
    expect(
      resolveProjectorStageChrome({ mode: 'borderless', menuVisible: false, uiPulse: true })
        .menuButton,
    ).toBe(false);
    expect(
      resolveProjectorStageChrome({ mode: 'fullscreen', menuVisible: false, uiPulse: true })
        .menuButton,
    ).toBe(false);
  });
});

describe('readProjectorWindowModeFromSearch', () => {
  it('читает корректный режим из query', () => {
    expect(readProjectorWindowModeFromSearch('?mode=projector&windowMode=borderless')).toBe(
      'borderless',
    );
    expect(readProjectorWindowModeFromSearch('?windowMode=windowed')).toBe('windowed');
    expect(readProjectorWindowModeFromSearch('?windowMode=fullscreen')).toBe('fullscreen');
  });

  it('возвращает null для отсутствующего или некорректного параметра', () => {
    expect(readProjectorWindowModeFromSearch('?mode=projector')).toBeNull();
    expect(readProjectorWindowModeFromSearch('')).toBeNull();
    expect(readProjectorWindowModeFromSearch('?windowMode=')).toBeNull();
    expect(readProjectorWindowModeFromSearch('?windowMode=kiosk')).toBeNull();
  });
});

describe('isProjectorWindowDragTarget', () => {
  it('определяет элемент drag-области по атрибуту', () => {
    const element = document.createElement('div');
    element.setAttribute('data-projector-window-drag', 'true');
    expect(isProjectorWindowDragTarget(element)).toBe(true);
  });

  it('определяет вложенный элемент кнопки внутри drag-области', () => {
    const parent = document.createElement('div');
    parent.setAttribute('data-projector-window-drag', 'true');
    const child = document.createElement('span');
    parent.appendChild(child);
    document.body.appendChild(parent);
    expect(isProjectorWindowDragTarget(child)).toBe(true);
    document.body.removeChild(parent);
  });

  it('не считает обычный элемент сцены областью перетаскивания', () => {
    const stage = document.createElement('canvas');
    document.body.appendChild(stage);
    expect(isProjectorWindowDragTarget(stage)).toBe(false);
    document.body.removeChild(stage);
  });

  it('безопасно обрабатывает не-элементы', () => {
    expect(isProjectorWindowDragTarget(null)).toBe(false);
    expect(isProjectorWindowDragTarget(undefined)).toBe(false);
    expect(isProjectorWindowDragTarget('div')).toBe(false);
    expect(isProjectorWindowDragTarget({})).toBe(false);
    expect(
      isProjectorWindowDragTarget({ closest: () => { throw new Error('boom'); } }),
    ).toBe(false);
  });
});

describe('константы стилей', () => {
  it('drag-область помечена app-region: drag', () => {
    expect(PROJECTOR_DRAG_REGION_STYLE.WebkitAppRegion).toBe('drag');
  });

  it('кнопки исключены из drag region', () => {
    expect(PROJECTOR_NO_DRAG_REGION_STYLE.WebkitAppRegion).toBe('no-drag');
  });
});
