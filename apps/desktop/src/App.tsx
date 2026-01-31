import { useEffect } from 'react';
import { TerminalPage } from './pages/TerminalPage';
import { useSettingsStore } from './state/settings.store';
import { installDebugConsole } from './services/debugConsole';

export default function App() {
  const init = useSettingsStore((s) => s.init);

  useEffect(() => {
    init();
  }, [init]);

  useEffect(() => {
    installDebugConsole();
  }, []);

  return <TerminalPage />;
}
