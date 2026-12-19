import { mount } from 'svelte';
import App from './App.svelte';
import './styles.css';
import { post } from './vscode-api';

// Webview errors are otherwise only visible in its devtools: forward them to the "Tracewave" log.
window.addEventListener('error', (event) => {
  post({
    type: 'log',
    level: 'error',
    msg: `${event.message} (${event.filename}:${event.lineno})`,
  });
});
window.addEventListener('unhandledrejection', (event) => {
  post({ type: 'log', level: 'error', msg: `Unhandled rejection: ${String(event.reason)}` });
});

const target = document.getElementById('app');
if (!target) throw new Error('Tracewave: #app element missing');

mount(App, { target });
