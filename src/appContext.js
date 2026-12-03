import { createContext } from "react";

// Item 16: the screens (src/screens/) used to be defined inside App(), so every App render
// made them new component types and React remounted them, losing their state (cart method,
// Account tab, filters, input focus). They now live at module scope and read what they
// need from App through this context, which App provides.
export const AppCtx=createContext(null);
