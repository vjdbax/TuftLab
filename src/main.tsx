import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ProjectorStageWindow from './components/ProjectorStageWindow';
import './index.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Корневой элемент #root не найден');
}

/* Режим окна проекции (?mode=projector): рендерим лёгкую сцену проектора
   вместо основного интерфейса редактора. */
const isProjectorStage = new URLSearchParams(window.location.search).get('mode') === 'projector';

createRoot(container).render(
  <StrictMode>
    {isProjectorStage ? <ProjectorStageWindow /> : <App />}
  </StrictMode>,
);
