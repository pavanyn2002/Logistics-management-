import { registerRootComponent } from 'expo';
// The background location task must be defined when the JS starts, before any screen, even with no UI.
import './src/background';
import App from './App';

registerRootComponent(App);
