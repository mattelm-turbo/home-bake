import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
// Playfair Display (landing tagline), served from our own site instead of Google Fonts.
import "@fontsource/playfair-display/latin-400-italic.css";
import "@fontsource/playfair-display/latin-500-italic.css";
import "@fontsource/playfair-display/latin-600-italic.css";

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)