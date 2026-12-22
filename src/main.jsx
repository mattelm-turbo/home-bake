import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { ErrorScreen } from './screens/ErrorScreen.jsx'
// Playfair Display (landing tagline), served from our own site instead of Google Fonts.
import "@fontsource/playfair-display/latin-400-italic.css";
import "@fontsource/playfair-display/latin-500-italic.css";
import "@fontsource/playfair-display/latin-600-italic.css";
// Luxe look block 1 (18 Dec): Inter for UI text, Playfair Display 600 for display headings. Self-hosted.
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/playfair-display/latin-600.css";

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorScreen><App /></ErrorScreen>
  </React.StrictMode>,
)