import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ProjectorStageWindow from './components/ProjectorStageWindow';
import ProjectorControlWindow from './components/ProjectorControlWindow';
import './index.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Корневой элемент #root не найден');
}

/* Режимы отдельных окон Electron:
   ?mode=projector          — лёгкая сцена проекции (второй экран);
   ?mode=projector-control  — отдельное системное окно пульта (BUG-20).
   Без параметров — основной интерфейс редактора. */
const pageMode = new URLSearchParams(window.location.search).get('mode');

createRoot(container).render(
  <StrictMode>
    {pageMode === 'projector' ? (
      <ProjectorStageWindow />
    ) : pageMode === 'projector-control' ? (
      <ProjectorControlWindow />
    ) : (
      <App />
    )}
  </StrictMode>,
);
