import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Gate } from './components/Gate';
import { startDesktop } from './desktop/start';
import './styles.css';

const root = createRoot(document.getElementById('root')!);

// The database and the local /api start first (src/desktop/start.ts).
startDesktop().then(
  () => root.render(
    <StrictMode>
      <Gate />
    </StrictMode>,
  ),
  (e: unknown) => {
    root.render(
      <main className="gate"><div className="card gate-card">
        <h1 className="t-h2">Runup can’t start</h1>
        <p>{e instanceof Error ? e.message : String(e)}</p>
      </div></main>,
    );
  },
);
