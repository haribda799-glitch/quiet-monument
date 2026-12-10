import './styles.css';
import { RecoveryController } from './controller.js';
import { mountDecoderApp } from './ui.js';

const root = document.getElementById('app');
if (root !== null) {
  mountDecoderApp(root, new RecoveryController());
}
