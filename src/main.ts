import './ui/app.css';
import { App } from './app/app';

declare global {
  interface Window {
    Asc?: any;
  }
}

let appInstance: App | null = null;

function ensureApp(): App {
  if (!appInstance) {
    const plugin = window.Asc && window.Asc.plugin;
    if (!plugin) throw new Error('Plugin API ONLYOFFICE недоступен.');
    appInstance = new App(plugin);
  }
  return appInstance;
}

function boot(): void {
  const asc = window.Asc;
  if (!asc || !asc.plugin) return;
  asc.plugin.init = function () {
    const app = ensureApp();
    void app.init().catch((e) => {
      const root = document.getElementById('app');
      if (root) {
        root.textContent = `Ошибка запуска панели: ${e instanceof Error ? e.message : String(e)}`;
      }
    });
  };
  asc.plugin.button = function () {
    try {
      asc.plugin.executeCommand('close', '');
    } catch {
      // ignore
    }
  };
}

boot();
