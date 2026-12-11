import { IThemeManager } from '@jupyterlab/apputils';
import { IChangedArgs } from '@jupyterlab/coreutils';
import { SimplifiedOutputArea } from '@jupyterlab/outputarea';

import type { SpectaCellOutput } from '../specta_cell_output';
import { collectWidgetState } from './capture';
import {
  IWidgetManagerState,
  WIDGET_STATE_MIMETYPE,
  WIDGET_VIEW_MIMETYPE
} from './format';

// The scripts ipywidgets' "Embed widgets" uses
const REQUIREJS_URL =
  'https://cdnjs.cloudflare.com/ajax/libs/require.js/2.3.4/require.min.js';
const EMBED_DIR =
  'https://cdn.jsdelivr.net/npm/@jupyter-widgets/html-manager@^1.0.1/dist/';

/**
 * Turn a rendered Specta view into an HTML page.
 */
export async function renderHtml(options: {
  node: HTMLElement;
  outputs: SpectaCellOutput[];
  title: string;
  themeManager?: IThemeManager;
}): Promise<string> {
  const { node, outputs, title, themeManager } = options;
  const clone = node.cloneNode(true) as HTMLElement;
  Private.copyCanvases(node, clone);
  const widgetState = await Private.restoreOutputs(node, clone, outputs);
  const themes = await Private.captureThemes(node, themeManager);
  const common = themes[0].sheets.filter(sheet =>
    themes.every(theme => theme.sheets.includes(sheet))
  );

  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${Private.escape(title)}</title>`,
    '<style>',
    ...Private.css(common),
    'html, body { height: auto; overflow: auto; }',
    '</style>',
    ...themes.map((theme, index) => Private.themeStyle(theme, common, !index))
  ];
  if (widgetState) {
    head.push(
      `<script src="${REQUIREJS_URL}"></script>`,
      // The base can't be the page URL in JupyterLab's HTML viewer (blob:)
      `<script>require.config({ baseUrl: '${EMBED_DIR}' });</script>`,
      `<script src="${EMBED_DIR}embed-amd.js"></script>`,
      Private.script(WIDGET_STATE_MIMETYPE, widgetState)
    );
  }

  // Its style is in the :root rule of each theme
  const html = Private.readAttributes(document.documentElement);
  delete html.style;

  const body = [clone.outerHTML];
  if (themes.length > 1) {
    body.push(Private.themeScript(themes));
  }

  return [
    '<!DOCTYPE html>',
    `<html${Private.attributes(html)}>`,
    '<head>',
    ...head,
    '</head>',
    `<body${Private.attributes(themes[0].body)}>`,
    ...body,
    '</body>',
    '</html>'
  ].join('\n');
}

namespace Private {
  // A copied canvas is blank, so the copy gets an image of it
  export function copyCanvases(node: Element, clone: Element): void {
    const canvases = node.querySelectorAll('canvas');
    clone.querySelectorAll('canvas').forEach((canvas, index) => {
      const image = document.createElement('img');
      try {
        image.src = canvases[index].toDataURL();
      } catch (e) {
        return;
      }
      image.className = canvas.className;
      image.style.cssText = canvas.style.cssText;
      canvas.replaceWith(image);
    });
  }

  // Widgets and HTML outputs are put back as their source, to render again
  export async function restoreOutputs(
    node: Element,
    clone: Element,
    outputs: SpectaCellOutput[]
  ): Promise<IWidgetManagerState | null> {
    const rendered = Array.from(node.querySelectorAll('.jp-OutputArea-output'));
    const copies = clone.querySelectorAll('.jp-OutputArea-output');
    let widgetState: IWidgetManagerState | null = null;

    for (const el of outputs) {
      if (el.info.cellModel?.cell_type !== 'code') {
        continue;
      }
      const area = el.cellOutput as SimplifiedOutputArea;
      const outputModels = area.model.toJSON();
      outputModels.forEach((output, index) => {
        const renderer = area.widgets[index]?.node.querySelector(
          '.jp-OutputArea-output'
        );
        const copy = renderer && copies[rendered.indexOf(renderer)];
        if (!copy) {
          return;
        }
        const data = (output.data as Record<string, any>) ?? {};
        if (data[WIDGET_VIEW_MIMETYPE]) {
          copy.innerHTML = script(
            WIDGET_VIEW_MIMETYPE,
            data[WIDGET_VIEW_MIMETYPE]
          );
        } else if (
          area.rendermime.preferredMimeType(data, 'any') === 'text/html'
        ) {
          const html = data['text/html'];
          copy.innerHTML = Array.isArray(html) ? html.join('') : html;
        }
      });

      if (!widgetState) {
        widgetState = await collectWidgetState(area, outputModels);
      }
    }
    return widgetState;
  }

  export interface ITheme {
    name: 'light' | 'dark';
    sheets: CSSStyleSheet[];
    // The <html> style, the theme variables: JupyterLab's HTML viewer drops it
    root: string;
    body: Record<string, string>;
    background: string;
  }

  // The current theme, then the preferred one of the other kind if any
  export async function captureThemes(
    node: Element,
    manager?: IThemeManager
  ): Promise<ITheme[]> {
    const themes = [captureTheme(node)];
    const current = manager?.theme;
    if (!manager || !current) {
      return themes;
    }
    const other = manager.isLight(current)
      ? manager.preferredDarkTheme
      : manager.preferredLightTheme;
    if (
      !other ||
      !manager.themes.includes(other) ||
      manager.isLight(other) === manager.isLight(current)
    ) {
      return themes;
    }
    // Only the current theme is loaded: switch to the other one to read it
    try {
      await setTheme(manager, other);
      themes.push(captureTheme(node));
    } finally {
      await setTheme(manager, current);
    }
    return themes;
  }

  export function captureTheme(node: Element): ITheme {
    return {
      name: document.body.dataset.jpThemeLight === 'false' ? 'dark' : 'light',
      sheets: Array.from(document.styleSheets),
      root: document.documentElement.style.cssText,
      body: readAttributes(document.body),
      background: background(node)
    };
  }

  export function setTheme(
    manager: IThemeManager,
    name: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const changed = (
        sender: IThemeManager,
        args: IChangedArgs<string, string | null>
      ) => {
        if (args.newValue === name) {
          manager.themeChanged.disconnect(changed);
          requestAnimationFrame(() => resolve());
        }
      };
      manager.themeChanged.connect(changed);
      manager.setTheme(name).catch(reject);
    });
  }

  // Only the saved theme shows until the page script picks one
  export function themeStyle(
    theme: ITheme,
    common: CSSStyleSheet[],
    saved: boolean
  ): string {
    const rules = [
      ...css(theme.sheets.filter(sheet => !common.includes(sheet))),
      `:root { ${theme.root} }`,
      `body { background: ${theme.background} !important; }`
    ];
    const media = saved ? '' : ' media="not all"';
    return `<style data-theme="${theme.name}"${media}>\n${rules.join('\n')}\n</style>`;
  }

  // Shows the theme the host asks for, like JupyterLite
  export function themeScript(themes: ITheme[]): string {
    const bodies: Record<string, Record<string, string>> = {};
    themes.forEach(theme => (bodies[theme.name] = theme.body));
    return `<script>(${followTheme})(${json(bodies)})</script>`;
  }

  // Runs in the page
  export function followTheme(
    bodies: Record<string, Record<string, string>>
  ): void {
    const show = (theme: string | null) => {
      if (!theme || !bodies[theme]) {
        return;
      }
      document
        .querySelectorAll<HTMLStyleElement>('style[data-theme]')
        .forEach(style => {
          style.media = style.dataset.theme === theme ? 'all' : 'not all';
        });
      for (const [name, value] of Object.entries(bodies[theme])) {
        document.body.setAttribute(name, value);
      }
    };
    show(new URLSearchParams(location.hash.slice(1)).get('theme'));
    window.addEventListener('message', event => {
      if (event.data?.type === 'THEME_CHANGED') {
        show(event.data.resolvedTheme);
      }
    });
  }

  export function css(sheets: CSSStyleSheet[]): string[] {
    const rules: CSSRule[] = [];
    for (const sheet of sheets) {
      try {
        rules.push(...Array.from(sheet.cssRules));
      } catch (e) {
        // Cross-origin stylesheet
      }
    }
    // @import rules (the theme fonts) are ignored unless first
    rules.sort(
      (a, b) =>
        Number(b instanceof CSSImportRule) - Number(a instanceof CSSImportRule)
    );
    return rules.map(rule => rule.cssText);
  }

  export function background(node: Element): string {
    for (let el: Element | null = node; el; el = el.parentElement) {
      const color = getComputedStyle(el).backgroundColor;
      if (color !== 'rgba(0, 0, 0, 0)') {
        return color;
      }
    }
    return 'none';
  }

  export function readAttributes(element: Element): Record<string, string> {
    const values: Record<string, string> = {};
    for (const attr of Array.from(element.attributes)) {
      values[attr.name] = attr.value;
    }
    return values;
  }

  export function attributes(values: Record<string, string>): string {
    return Object.entries(values)
      .map(([name, value]) => ` ${name}="${escape(value)}"`)
      .join('');
  }

  export function escape(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  export function script(type: string, data: unknown): string {
    return `<script type="${type}">${json(data)}</script>`;
  }

  export function json(data: unknown): string {
    // `</` would close the script tag early
    return JSON.stringify(data).replace(/<\//g, '<\\/');
  }
}
